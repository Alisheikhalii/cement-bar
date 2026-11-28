# گزارش امنیتی — `cement-bar`

> فاز ۴ (PLAN §P4، ایجنت M) | تاریخ: ۱۴۰۵/۰۹/۰۷ (۲۰۲۶-۱۱-۲۸)
> دامنه: کل کدبیس P1–P3 (`packages/*`، `apps/api`، `apps/web`، `infra/*`، CI) بر مبنای OWASP Top 10 (2021) و OWASP ASVS L2.
> این گزارش **مستقل** از پیاده‌سازی است؛ یافته‌ها با شاهد `file:line` ثبت شده‌اند و اصلاح‌ها باید توسط ایجنت اصلی اعمال شود.

---

## ۱. خلاصه اجرایی

- هیچ یافته‌ی **Critical** یا **High** در بازبینی کد و در `pnpm audit --prod` پیدا نشد.
- کنترل‌های محوری درست پیاده‌سازی شده‌اند: scoping فقط از session، `RolesGuard` سراسری، JWT کوتاه‌عمر + بررسی session در هر درخواست، refresh چرخشی با تشخیص reuse، تک‌نشست راننده، CSRF double-submit + Origin، argon2id، AES-256-GCM برای PII، قیدهای اتمیک DB، append-only بودن audit/queue_events، و سخت‌سازی کانتینرها.
- **۲ یافته‌ی Medium** باز است:
  1. **F-01** — رویدادهای SSE `window.changed` فقط با `tenantId` فیلتر می‌شوند؛ اپراتور باربری B (و هر راننده‌ی همان tenant) رویدادهای چرخش فله‌ی باربری A را دریافت می‌کند (نشت اطلاعات بین باربری‌ها؛ Q-P3-8).
  2. **F-02** — query string درخواست‌ها در لاگ‌های دسترسی Pino و Nginx ثبت می‌شود؛ جستجوهایی مثل `?q=0912...` می‌توانند موبایل/نام/پلاک را در لاگ‌ها لو بدهند (نقض A09 «لاگ بدون PII»).
- **۴ یافته‌ی Low** و چند مورد Info/Accepted در §۵ فهرست شده‌اند. هیچ‌کدام از آن‌ها به‌تنهایی اجازه‌ی دسترسی غیرمجاز، تغییر داده‌ی tenant دیگر یا دور زدن پرداخت/عدالت تخصیص نمی‌دهد.
- ابزارهای OSV/Gitleaks/ZAP طبق محدوده‌ی این ایجنت اجرا نشدند؛ دستور دقیق اجرا در §۴ آمده است تا ایجنت اصلی نتیجه را در همین سند تکمیل کند.

---

## ۲. دامنه و روش

| بخش | بررسی‌شده |
|---|---|
| API | همه‌ی controller/serviceهای `apps/api/src/modules/*` (auth، factory، carrier، driver، announcements، queue، realtime، reports، audit، ops، public، throttle) |
| داده | `apps/api/prisma/schema.prisma`، migration `20261127055000_db_invariants`، `prisma/sql/constraints.sql`، seed |
| Web | `apps/web/next.config.mjs` (CSP/هدرها)، `apps/web/src/lib/api.ts` (CSRF/refresh)، جست‌وجوی sinkهای XSS |
| زیرساخت | `infra/nginx/**`، `infra/docker/**`، `infra/scripts/**`، `.github/workflows/**`، `.gitleaks.toml`، `osv-scanner.toml`، `pnpm-workspace.yaml` |
| تست | بازبینی suiteهای موجود و افزودن `apps/api/test/security/idor-matrix.int.test.ts` |

روش: بازبینی دستی کد + اجرای `pnpm audit` + typecheck + اجرای تست‌های integration جدید. ابزارهای پویا (OSV/Gitleaks/ZAP) در این محیط در دسترس/پایدار نبودند و به ایجنت اصلی سپرده شدند.

---

## ۳. کنترل‌های تأییدشده (شواهد مثبت)

| حوزه | کنترل | شاهد |
|---|---|---|
| A01 | `tenantId`/`carrierId`/`driverId` فقط از `AuthUser`؛ helperهای `scoped()` | `apps/api/src/common/auth/scoped.ts:21-48`، `apps/api/src/common/auth/auth.decorators.ts:24-27` |
| A01 | `AuthGuard` سراسری + بررسی خانواده‌ی نشست در هر درخواست | `apps/api/src/modules/auth/auth.guard.ts:37-46`، `apps/api/src/modules/auth/session.service.ts:150-168` |
| A01 | `RolesGuard` سراسری روی کنترلرها | `apps/api/src/app.module.ts:62-67`، `apps/api/src/common/auth/roles.guard.ts:14-25` |
| A01 | کنترلرهای P3 همه `@Roles` دارند و scope را از session می‌گیرند | `apps/api/src/modules/queue/carrier-queue.controller.ts:39-40`، `driver-queue.controller.ts:54-55`، `factory-monitor.controller.ts:7-8` |
| A02 | argon2id با m=19456 KiB، t=2، p=1 | `apps/api/src/config/app-config.ts:49`، `apps/api/src/modules/auth/password.service.ts:6-16` |
| A02 | AES-256-GCM + HMAC برای کد ملی/شبا؛ کلید فقط env و طول ۳۲ بایت اعتبارسنجی می‌شود | `apps/api/src/common/crypto/field-crypto.ts:1-50`، `apps/api/src/common/common.module.ts:17-21` |
| A02 | کوکی‌ها: HttpOnly، SameSite=Strict، Secure در prod، `__Host-` در prod | `apps/api/src/modules/auth/auth.cookies.ts:12-52` |
| A02 | TLS 1.2/1.3، HSTS یک‌ساله، `server_tokens off` | `infra/nginx/templates/https.conf.template:10-17`، `infra/nginx/snippets/security-headers.conf:4` |
| A03 | Prisma پارامتری و raw SQL فقط با `Prisma.sql`/template parameter | `apps/api/src/modules/queue/driver-reservations.service.ts:261-290`، `apps/api/src/common/quota/quota.service.ts:26-44` |
| A03 | همه‌ی DTOهای auth/queue/حساس `.strict()` | `packages/shared/src/schemas.ts:77-115`، `packages/shared/src/dto/queue.ts:44-69` |
| A03 | هیچ `dangerouslySetInnerHTML`/`innerHTML` در web | جست‌وجوی repo: فقط کامنت توضیحی در `AllocationRunModal.tsx:10` |
| A03 | آپلود فقط xlsx با magic bytes، OOXML marker، نام تصادفی سمت سرور و حداکثر ۱۰MB | `apps/api/src/modules/factory/file-check.ts:33-56`، `apps/api/src/modules/factory/daily-files.controller.ts:28-33` |
| A04 | ایندکس یکتای رزرو فعال، exclusion عضویت گروه، trigger append-only، CHECKها | `apps/api/prisma/sql/constraints.sql:7-54` |
| A04 | رزرو اتمیک `FOR UPDATE SKIP LOCKED` + idempotency key | `apps/api/src/modules/queue/driver-reservations.service.ts:70-78,274-290`، schema `Reservation.@@unique([driverId, idempotencyKey])` |
| A05 | helmet، CSP، `x-powered-by` خاموش، خطای بدون stack | `apps/api/src/configure-app.ts:24-46`، `apps/api/src/common/errors/error-mapping.ts:58-80` |
| A05 | کانتینرها non-root + `read_only` + `cap_drop: ALL` + `no-new-privileges` | `infra/docker/Dockerfile.api:88-96`، `infra/docker/compose.prod.yml:27-42,150-175` |
| A05 | `/api/metrics` فقط از شبکه‌ی داخلی (هم peer و هم `req.ip` خصوصی) و Nginx آن را 404 می‌کند | `apps/api/src/modules/ops/ops.module.ts:36-41`، `infra/nginx/templates/https.conf.template:27-28` |
| A06 | lockfile، overrideهای امنیتی، Dependabot، audit/osv/gitleaks در CI | `pnpm-workspace.yaml:1-28`، `.github/workflows/ci.yml:110-136` |
| A07 | قفل ۵/۱۵ دقیقه، rate limit ورود (IP+شناسه)، refresh چرخشی و reuse، تک‌نشست راننده | `apps/api/src/modules/auth/auth.service.ts:45-90,94-127`، `session.service.ts:42-77` |
| A07 | CSRF double-submit + Origin برای متدهای غیر GET | `apps/api/src/common/auth/csrf.ts:26-35` |
| A08 | CI روی push/PR؛ gitleaks با تاریخچه؛ release با SHA256SUMS | `.github/workflows/ci.yml:1-30`، `.github/workflows/release.yml` |
| A09 | audit/queue_events append-only؛ payloadهای ثبت‌نام و master data بدون PII | `apps/api/prisma/sql/constraints.sql:42-54`، `apps/api/src/modules/auth/register-driver.service.ts:91-97` |
| A10 | هیچ fetch خروجی به URL کاربر؛ تنها fetch هم‌مبدأ `/api` در web و healthcheck داخلی | `apps/web/src/lib/api.ts:102`، `apps/web/src/components/carrier/DailyFilesView.tsx:27`، جست‌وجوی `http(s)://` در `src` خالی بود |

---

## ۴. نتایج ابزارها

### ۴.۱ `pnpm audit` (اجرا شد)

دستور:
```bash
pnpm audit --prod --audit-level high --registry=https://registry.npmjs.org
```
نتیجه: **۴ آسیب‌پذیری moderate، صفر High/Critical**. خروجی `--audit-level high` با کد 0 پایان یافت.

| بسته | شدت | محدوده‌ی آسیب‌پذیر | نسخه‌ی اصلاح | advisory |
|---|---|---|---|---|
| `file-type` (از NestJS) | moderate | `>=13.0.0 <21.3.1` | `>=21.3.1` | GHSA-5v7r-6r5c-r473 |
| `file-type` (از NestJS) | moderate | `>=20.0.0 <=21.3.1` | `>=21.3.2` | GHSA-j47w-4g3g-c36v |
| `@nestjs/core` | moderate | `<=11.1.17` | `>=11.1.18` | GHSA-36xv-jgw5-4q75 |
| `uuid` (از exceljs) | moderate | `<11.1.1` | `>=11.1.1` | GHSA-w5hq-g745-h8pq |

این چهار مورد همان‌هایی هستند که در `osv-scanner.toml` با انقضای ۲۰۲۷-۰۱-۳۱ مستثنا شده‌اند (بخش F-11). هیچ‌کدام مسیر مستقیم RCE/افشا در کد این پروژه ندارند؛ `file-type` از مسیر `@nestjs/common` بارگذاری می‌شود و ورودی کاربر به آن نمی‌رسد (آپلود با magic-bytes دستی بررسی می‌شود).

### ۴.۲ OSV-Scanner (در انتظار اجرای ایجنت اصلی)

دستور CI:
```bash
go install github.com/google/osv-scanner/v2/cmd/osv-scanner@v2.0.2
"$(go env GOPATH)/bin/osv-scanner" scan source --lockfile=pnpm-lock.yaml
```
یا با Docker (برچسب تصویر را قبل از اجرا تأیید کنید):
```bash
docker run --rm -v "$PWD:/src" ghcr.io/google/osv-scanner:v2.0.2 scan source --lockfile=/src/pnpm-lock.yaml
```
نکته: `api.osv.dev` از این شبکه ناپایدار است؛ اگر scan آنلاین شکست خورد، از تصویر/دیتابیس آفلاین استفاده شود. نتیجه‌ی نهایی باید در جدول §۵ به‌روزرسانی شود.

### ۴.۳ Gitleaks (در انتظار اجرای ایجنت اصلی)

```bash
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:latest detect --source=/repo --config=/repo/.gitleaks.toml -v
```
پیکربندی موجود `.gitleaks.toml` فقط placeholderهای مستند، مسیر تست‌ها و lockfile را allow می‌کند. هیچ `.env`/`.pem`/`.key` در `git ls-files` نیست.

### ۴.۴ OWASP ZAP Baseline (در انتظار اجرای ایجنت اصلی)

```bash
# بعد از بالا آمدن stack محلی (docker compose -f infra/docker/compose.prod.yml ...)
docker run --rm -t -v "$PWD/infra/zap:/zap/wrk:rw" ghcr.io/zaproxy/zaproxy:stable \
  zap-baseline.py -t https://<DOMAIN> -r zap-report.html -J zap-report.json
```
انتظار می‌رود دو هشدار شناخته‌شده و پذیرفته‌شده ظاهر شوند:
- CSP شامل `script-src 'unsafe-inline'` برای Next.js (Q-B2 / F-12).
- هدرهای امنیتی از Nginx/Next می‌آیند و CSP توسط اپ ست می‌شود؛ ZAP ممکن است نبود CSP روی پاسخ‌های API را گزارش کند (پاسخ JSON است و CSP لازم ندارد).
هر هشدار High/Medium دیگر باید به §۵ اضافه و اصلاح شود.

### ۴.۵ Typecheck / Lint / تست‌ها

| مورد | دستور | نتیجه |
|---|---|---|
| typecheck API | `pnpm --filter @cb/api exec tsc --noEmit` | **سبز** (exit 0) — شامل فایل تست جدید |
| lint فایل تست جدید | `pnpm --filter @cb/api exec eslint test/security --max-warnings 0` | **اجرا نشد**: فرایند ESLint حتی برای یک فایل پس از ۱۲۰ ثانیه هیچ خروجی/پیشرفتی نداد (محیط اشباع). لطفاً ایجنت اصلی اجرا کند. |
| تست امنیتی جدید | `pnpm --filter @cb/api exec vitest run --project int test/security` | **اجرا نشد**: Vitest با poolهای `forks`، `threads` و `vmThreads` و همچنین کش تازه فقط تا `RUN v2.1.9` رسید و هیچ تستی اجرا نکرد. به احتمال زیاد علت محیطی است، نه خطای فایل: Node محلی `v24.11.1` است در حالی که CI روی Node 22 است و چند پروسه‌ی vitest/seed-bench موازی روی ماشین در حال اجرا بودند. |

> صداقت: تست جدید توسط typecheck تأیید شده، اما **نتیجه‌ی سبز آن در این جلسه ثبت نشده**؛ ایجنت اصلی باید آن را با Node 22 (مطابق CI) اجرا و خروجی را در همین بخش جایگزین کند. دستور بازاجرا در §۹ آمده است.

### ۴.۶ بازاجرا توسط ایجنت اصلی (پس از اصلاحات P4)

| مورد | دستور | نتیجه |
|---|---|---|
| تست امنیتی | `pnpm --filter @cb/api exec vitest run --project int test/security` | **سبز — ۱۵۰ تست** (شامل ماتریس نقش و IDOR) |
| typecheck / lint | `pnpm typecheck` و `pnpm lint` | هر دو سبز |
| `pnpm audit --prod --audit-level high` | با `--registry=https://registry.npmjs.org` | exit 0؛ ۰ High/Critical، ۴ moderate (prod) |
| osv-scanner (Docker) | `scan source --lockfile=pnpm-lock.yaml --config=osv-scanner.toml` | **No issues found**؛ پس از ارتقای vitest 4 همه‌ی advisoryهای dev-only ناپدید شدند و فقط چهار مورد prod (که در `osv-scanner.toml` دلیل/انقضا دارند) filter می‌شوند |
| gitleaks (Docker، کل تاریخچه) | `gitleaks detect --source=/repo` | **no leaks found** (۲۸ commit) |
| ZAP baseline | روی استک محلی | **اجرا نشد** — اجرای آن نیازمند استک TLS/compose تولیدی است؛ در RUNBOOK §۱۱.۲ باقی است |

اصلاحات اعمال‌شده برای F-01 تا F-07 و تست واحد مربوطه (`realtime.filter.spec.ts`، `logger.config.spec.ts`،
افزوده به `list.spec.ts`) در جدول §۵ با وضعیت **Fixed (P4)** علامت خورده‌اند. مورد F-11 (advisoryهای dev-only)
پس از ارتقای vitest 4 **بسته شد**؛ باقی‌ماندهٔ prod (NestJS 11، file-type، uuid/exceljs) طبق قرار `osv-scanner.toml`
تا `2027-01-31` Accepted است.
>
> برای شفافیت: یک اشکال ساخت تست هم شناسایی و پیش از پایان اصلاح شد — مسیر/بدنه‌ی سناریوهای CSRF به‌صورت lazy شد تا پیش از `beforeAll` با شناسه‌های خالی ارزیابی نشود.

---

## ۵. جدول یافته‌ها

| ID | حوزه | شدت | یافته | شاهد | وضعیت | توصیه |
|---|---|---|---|---|---|---|
| F-01 | A01 | **Medium** | رویداد SSE `window.changed` فقط با `tenantId` فیلتر می‌شود؛ payload شامل `carrierId`، عنوان گروه و شمارش‌هاست. اپراتور/راننده‌ی باربری دیگر در همان tenant آن را دریافت می‌کند (نشت زنده‌ی چرخش فله). | `apps/api/src/modules/realtime/realtime.controller.ts:56-59`، `apps/api/src/modules/queue/queue-engine.service.ts:505-512,580-586`؛ Q-P3-8 در DECISIONS | **Fixed (P4)** — `carrierId` روی `QueueSseEvent`؛ فیلتر `shouldDeliverQueueEvent` + تست واحد ۶ حالته | `carrierId` را به `QueueSseEvent` اضافه کنید و در `RealtimeController` برای `CARRIER_OPERATOR` و `DRIVER` فقط رویدادهای همان `carrierId` را عبور دهید؛ `FACTORY_OPERATOR` همه‌ی tenant. برای راننده، carrier او را از `driverId` یک‌بار lookup کنید (cache). یا کانال Redis per-carrier. |
| F-02 | A09 | **Medium** | query string در `req.url` (Pino) و `$request` (Nginx) ثبت می‌شود؛ جستجوهای `?q=<mobile>` در `/carrier/drivers`، `/carrier/permits`، `/driver/loads` و گزارش‌ها موبایل/نام/پلاک را در لاگ لو می‌دهند. مسیرهای redaction فعلی فقط header و کلیدهای body را می‌پوشانند. | `apps/api/src/common/logging/logger.config.ts:5-27`، `infra/nginx/nginx.conf:34-36` | **Fixed (P4)** — `requestPath()` در Pino و `$uri` در Nginx؛ تست واحد | در Pino فقط path بدون query لاگ شود (یا query paramهای حساس ماسک شوند)؛ در Nginx از `$uri` به‌جای `$request` استفاده شود. یک تست/بازبینی لاگ اضافه شود. |
| F-03 | A01 | Low (Medium در multi-tenant) | `POST /api/auth/register-driver` باربری را فقط با `id` و `status=ACTIVE` پیدا می‌کند و به `PUBLIC_TENANT_ID` محدود نمی‌کند؛ فراخوان عمومی می‌تواند راننده‌ی PENDING در tenant دیگر بسازد. در v1 تک‌tenant بی‌اثر است. | `apps/api/src/modules/auth/register-driver.service.ts:37-43` | **Fixed (P4)** — مرز فقط با `PUBLIC_TENANT_ID`؛ تست integration با app دوم | `tenantId` را از `PUBLIC_TENANT_ID` (یا قدیمی‌ترین tenant) بگیرید و همان را در `where` carrier بگذارید؛ تست `it.fails` در suite جدید با F-03 علامت خورده است. |
| F-04 | A07 | Low | `POST /api/auth/refresh` نه در Nginx و نه در Nest bucket اختصاصی ندارد و فقط تحت سقف عمومی ۱۰۰r/s است؛ امکان session-churn/DoS و بار DB بدون محدودیت. (توکن ۲۵۶ بیتی است، brute-force عملی نیست.) | `apps/api/src/modules/auth/auth.controller.ts:50-58`، `apps/api/src/modules/throttle/rate-limit.module.ts:33-60`، `infra/nginx/templates/https.conf.template:30-34` | **Fixed (P4)** — bucket `refresh` در Nest + zone `refresh` در Nginx | bucket `refresh` (مثلاً ۲۰/دقیقه به‌ازای IP) در Nest و location متناظر در Nginx اضافه شود. |
| F-05 | A03 | Low | escape صریح formula injection در xlsx وجود ندارد؛ همه‌ی مقادیر متنی با `String(v)` نوشته می‌شوند. ExcelJS رشته را به‌صورت shared string ذخیره می‌کند (نه formula)، بنابراین بهره‌برداری واقعی بسیار کم است، ولی GUIDELINES §۴ پیشوند `'` برای `= + - @` را الزام کرده. | `apps/api/src/common/list/list-response.ts:43-64` | **Fixed (P4)** — `escapeSpreadsheetFormula` با تست واحد | در `xlsxCell` برای `type === 'string'` (و enum/text) اگر `/^[=+\-@]/` بود پیشوند `'` بگذارید و unit test اضافه کنید. |
| F-06 | A04 | Low | timestamp رویداد SSE با `new Date()` ساخته می‌شود، نه `ClockService`؛ با `FakeClock` قابل تست/تکرار نیست و با قاعده‌ی «بدون Date.now در منطق» ناسازگار است. | `apps/api/src/modules/queue/queue-engine.service.ts:48-53` | **Fixed (P4)** — `sse()` زمان `now` (ClockService) می‌گیرد | `sse()` را به `clock.now()` وابسته کنید (پارامتر `at` از caller که همین حالا `now` را دارد). |
| F-07 | A01 | Low | `CarrierCancelService.reload()` بعد از مجوزدهی scoped با `findUniqueOrThrow` بدون scope دوباره می‌خواند. اکنون چون فقط پس از lookup scoped فراخوانی می‌شود قابل بهره‌برداری نیست، اما الگوی شکننده است. | `apps/api/src/modules/queue/carrier-cancel.service.ts:310-313` | **Fixed (P4)** — `reload()` با scope باربری | `reload` را با `{ id, tenantId, carrierId }` scoped کنید. |
| F-08 | A02 | Low | `carriers.nationalId` به‌صورت plaintext ذخیره می‌شود، در حالی که کد ملی راننده/طرفین/صاحب کالا رمزنگاری شده. اگر شناسه‌ی ملی حقوقی باربری هم PII تلقی شود، ناسازگار است. | `apps/api/prisma/schema.prisma:244` | Accepted (نیازمند تصمیم مالک) | در صورت نیاز، `nationalIdEnc`/`nationalIdHash` برای carrier اضافه شود (migration غیرمخرب). |
| F-09 | A05 | Info | `/api/healthz` و `/api/readyz` عمومی‌اند و `readyz` وضعیت DB/Redis را برمی‌گرداند. اطلاعات حساسی نیست. | `apps/api/src/modules/ops/ops.module.ts:19-33` | Accepted | اگر لازم شد، `readyz` را هم مثل metrics به شبکه‌ی داخلی محدود کنید. |
| F-10 | A07 | Info | قفل حساب وجود کاربر را افشا می‌کند و `failedLogins` پنجره‌ی زمانی ندارد (Q-A5). رفتار آگاهانه و مستند است. | `apps/api/src/modules/auth/auth.service.ts:45-90`، DECISIONS Q-A5 | Accepted | اگر افشای وجود کاربر مهم شد، پاسخ یکسان برای lock/incorrect و ستون `firstFailedAt` اضافه شود. |
| F-11 | A06 | Info (با انقضا) | ۲۱ advisory در `osv-scanner.toml` مستثنا شده‌اند (انقضا ۲۰۲۷-۰۱-۳۱). دو مورد **Critical dev-only** (tinypool) و یک **High dev-only** (vite) در آن‌ها هست. prod audit فقط ۴ moderate دارد. ارتقای vitest 4 و NestJS 11 همچنان لازم است. | `osv-scanner.toml:1-80`، DECISIONS Q-M2 | Accepted تا انقضا | vitest 4 + `tinypool>=2.1.2` + `vite>=6.4.4`، NestJS 11.1.18+ و exceljs/uuid. سپس ورودی‌های `osv-scanner.toml` حذف شوند. |
| F-12 | A02/A05 | Info | CSP برای اسکریپت‌ها `'unsafe-inline'` دارد (Next inline bootstrap)، بدون nonce؛ `'unsafe-eval'` فقط dev. هیچ مبدأ خارجی، `dangerouslySetInnerHTML` یا sink شناخته‌شده‌ای وجود ندارد. | `apps/web/next.config.mjs:7-33`، DECISIONS Q-B2 | Accepted | اگر XSS sink جدیدی اضافه شد، به nonce/middleware مهاجرت کنید. ZAP ممکن است این را flag کند. |
| F-13 | A01 | Info | اپراتور باربری صاحب بار، کد ملی/موبایل راننده‌ی باربری دیگر را روی مجوز خود می‌بیند (سناریوی T2: راننده‌ی A بار B را می‌گیرد). برای شناسایی راننده لازم است، اما ریسک حریم خصوصی بین‌باربری است. | `apps/api/src/modules/carrier/permit-rows.service.ts:154,182-184`، PRD T2 | Accepted | اگر مالک بخواهد، `nationalId` را در نمای باربری ماسک کنید و فقط کارخانه مقدار کامل را ببیند. |
| F-14 | A08 | Info | تصاویر prod با tag (نه digest) ارجاع می‌شوند؛ بسته‌ی آفلاین `SHA256SUMS` دارد اما compose آن را enforce نمی‌کند. همچنین نصب build-time `prisma` با `npm install` بدون `--ignore-scripts` انجام می‌شود (نصب‌های pnpm با `allowBuilds` محدود شده‌اند). | `infra/docker/compose.prod.yml:18-19`، `.github/workflows/release.yml`، `infra/docker/Dockerfile.api:29,63` | Accepted | در استقرار، digest را pin یا SHA256SUMS را قبل از `docker load` بررسی کنید؛ برای نصب prisma CLI در صورت امکان `--ignore-scripts` اضافه شود. |
| F-15 | A05 | Info | worker هیچ healthcheck HTTP ندارد (Q-C2). امنیتی نیست، اما خرابی worker دیده نمی‌شود. | `infra/docker/compose.prod.yml:120-135` | Accepted (Q-C2) | یک `/healthz` سبک روی پورت داخلی worker اضافه شود. |
| F-16 | A02/A09 | Info | seed توسعه رمزهای پیش‌فرض (`D.PASSWORDS`) و داده‌ی دمو می‌سازد. هرگز نباید در prod اجرا شود؛ `gen-secrets.sh` رمزهای قوی می‌سازد. | `apps/api/prisma/seed.ts:274-292`، `apps/api/prisma/seed/data.ts`، `infra/scripts/gen-secrets.sh` | Accepted | در RUNBOOK تأکید شود `pnpm db:seed` فقط dev است. |

---

## ۶. ماتریس پوشش endpoint / نقش

`RolesGuard` سراسری است و کنترلرها `@Roles` دارند؛ ماتریس زیر نقش مجاز هر خانواده را نشان می‌دهد. تست‌های موجود + suite جدید برای هر ردیف حداقل یک مسیر موفق و یک مسیر رد دارند.

| کنترلر / خانواده | نقش مجاز | نمونه endpoint | تست |
|---|---|---|---|
| `AuthController` | عمومی: login/refresh/logout/register-driver؛ احرازشده: me/change-password | `/api/auth/*` | `test/auth.int.test.ts` |
| `FactoryModule` (carriers، halls، drivers، policies، master-data، daily-files، audit-sessions، dashboard) | `FACTORY_OPERATOR` | `/api/factory/*` | `test/factory-*.int.test.ts`، `test/roles.int.test.ts` |
| `CarrierModule` (dashboard، drivers، permits، daily-files، master-data) | `CARRIER_OPERATOR` | `/api/carrier/*` | `test/carrier*.int.test.ts`، `test/roles.int.test.ts` |
| `DriverModule` (dashboard، profile، vehicle، companies، hall-hours) | `DRIVER` | `/api/driver/*` | `test/driver.int.test.ts` |
| `CarrierQueueController` (groups، bulk settings/live/halt/close، cancel-requests، permits/manual) | `CARRIER_OPERATOR` | `/api/carrier/groups`، `/api/carrier/bulk/*` | `test/queue-carrier.int.test.ts`، `test/queue-cancel.int.test.ts`، **suite جدید** |
| `DriverQueueController` (halls، bag، bulk، loads، reservations، history) | `DRIVER` | `/api/driver/bag`، `/api/driver/reservations` | `test/queue-*.int.test.ts`، **suite جدید** |
| `FactoryMonitorController` (monitor، allocation-runs، bulk-fairness) | `FACTORY_OPERATOR` | `/api/factory/monitor` | **suite جدید** |
| `RealtimeController` | هر کاربر احرازشده (فیلتر tenant/user) | `/api/events` | `test/queue-sse.int.test.ts`، **suite جدید** (anonymous 401) |
| `PublicController` | عمومی | `/api/public/*` | `test/register-driver.int.test.ts` |
| `OpsController` | عمومی (metrics محدود به IP خصوصی) | `/api/healthz`، `/api/readyz`، `/api/metrics` | `test/ops.int.test.ts` |

ماتریس خودکار suite جدید: ۳۱ endpoint فاز ۳ × سه نقش × ناشناس. برای نقش غیرمجاز `403 FORBIDDEN` و برای ناشناس `401 UNAUTHENTICATED` assert می‌شود.

---

## ۷. موارد IDOR و جداسازی tenant (تست‌شده)

| # | سناریو | انتظار | پوشش |
|---|---|---|---|
| 1 | باربری B: خواندن/تغییر/حذف گروه‌های A، اعضا، reorder | 404/400 و بدون تغییر | suite جدید + `queue-carrier` |
| 2 | باربری B: بستن پنجره‌ی فله‌ی A | 404 و پنجره باز می‌ماند | suite جدید |
| 3 | باربری B: approve/reject درخواست لغو A | 404 و وضعیت PENDING | suite جدید + `queue-cancel` |
| 4 | مجوز دستی: B روی اعلام بار A؛ A برای راننده‌ی B | 404 / 409 و بدون رزرو | suite جدید |
| 5 | تنظیمات چرخش و halt باربری B روی A اثر نکند | تنظیمات A ثابت؛ پنجره‌ی A باز | suite جدید |
| 6 | کارخانه‌ی tenant B: monitor، allocation-run، permits/aggregate، fairness | 404/خالی | suite جدید + `reports` + `factory-ops` |
| 7 | راننده‌ی دیگر: cancel-request روی رزرو من | 404 و وضعیت ثابت | suite جدید + `queue-cancel` |
| 8 | راننده‌ی باربری B در همان tenant: رزرو بار GROUP باربری A | 403 `NOT_IN_GROUP` (`AC-7`) | suite جدید |
| 9 | راننده‌ی tenant B: load detail / loads / bulk / cancel | 404/خالی | suite جدید |
| 10 | تزریق `carrierId`/`driverId`/`tenantId` در body | 400 (Zod strict) و بدون اثر | suite جدید |
| 11 | `?carrierId=` در گزارش باربری (گسترش scope) | 400 | `reports` + suite جدید |
| 12 | `?carrierId=` کارخانه فقط فیلتر داخل tenant | خالی برای UUID tenant دیگر | suite جدید |
| 13 | فایل روزانه: باربری B دانلود فایل A؛ مسیر `../` | 404 | `carrier-permits` |
| 14 | کارخانه: باربری/راننده/سالن/فایل/جلسه/audit در tenant دیگر | 404/خالی | `factory-ops` |
| 15 | ثبت‌نام عمومی با باربری tenant دیگر | **در حال حاضر 201** (F-03) | suite جدید (`it.fails`) |

---

## ۸. ریسک‌های باقی‌مانده و یادداشت‌های مثبت کاذب

### ریسک‌های باقی‌مانده
1. **F-01 (SSE)** تا تصمیم مالک درباره‌ی محرمانه بودن عنوان گروه‌ها باز است. اگر Q-P3-8 «عنوان گروه محرمانه نیست» را تأیید کند، می‌توان آن را Accepted کرد؛ در غیر این صورت اصلاح لازم است.
2. **F-02 (لاگ PII)** با هر جستجوی موبایل/نام در پنل‌ها تکرار می‌شود. اصلاح ساده است اما تا انجام نشود، A09 کامل نیست.
3. **F-03** فقط در استقرار multi-tenant اهمیت دارد؛ v1 تک‌tenant است.
4. وابستگی‌های dev-only با advisoryهای Critical/High تا انقضای ۲۰۲۷-۰۱-۳۱ مستثنا هستند؛ این تصمیم مالک (Q-M2) است و باید در P4 با ارتقای vitest 4 بسته شود.
5. CSP با `'unsafe-inline'` ریسک XSS را در صورت ورود sink جدید بالا می‌برد. در حال حاضر sink شناخته‌شده‌ای نیست.
6. rate limit Nginx به‌ازای IP است و رانندگان پشت CGNAT ممکن است IP مشترک داشته باشند (Q-C1)؛ محدودیت اصلی per-user در Nest است.

### مثبت کاذب‌های احتمالی ابزارها
- **CSP `unsafe-inline`**: آگاهانه (Q-B2)؛ Next.js اسکریپت inline تزریق می‌کند. ZAP آن را Medium گزارش می‌کند.
- **`x-powered-by`**: در هر دو اپ خاموش است (`configure-app.ts:26`، `next.config.mjs:52`)؛ اگر ZAP گزارش داد، احتمالاً از یک پاسخ استاتیک Nginx است.
- **HSTS روی HTTP**: هدر HSTS فقط در server بلوک HTTPS ست می‌شود؛ نبودن آن روی پاسخ 301 پورت 80 طبیعی است.
- **`/api/metrics` 404**: عمدی است (`https.conf.template:27-28`)؛ دسترسی Prometheus از شبکه‌ی داخلی انجام می‌شود.
- **bcrypt/argon2 timing**: `dummyVerify` برای کاربر ناموجود اجرا می‌شود؛ اختلاف زمان باقی‌مانده ناچیز است.
- **`file-type`/`uuid` advisories**: نسخه‌ی آسیب‌پذیر در درخت prod هست، اما ورودی کاربر به مسیر آسیب‌پذیر نمی‌رسد؛ همچنان باید با ارتقا بسته شود.

---

## ۹. فهرست اولویت‌دار اصلاحات برای ایجنت اصلی

### اولویت ۱ — Medium (قبل از rc1)
1. **F-01**: فیلتر `carrierId` در `RealtimeController` (نقش‌محور) و افزودن `carrierId` به `QueueSseEvent`. تست: دو باربری در یک tenant؛ اپراتور B هیچ رویداد A نبیند.
2. **F-02**: حذف/ماسک query string از لاگ Pino و Nginx. تست: جستجوی موبایل، لاگ نباید آن را داشته باشد.

### اولویت ۲ — Low (در P4 یا بلافاصله بعد)
3. **F-03**: محدودسازی `register-driver` به `PUBLIC_TENANT_ID`. تست `it.fails` موجود را به تست عادی تبدیل کنید.
4. **F-04**: bucket `refresh` در Nest + location در Nginx.
5. **F-05**: escape `= + - @` در `xlsxCell` + unit test.
6. **F-06**: استفاده از `ClockService` در `sse()`.
7. **F-07**: scoped کردن `reload()` در `carrier-cancel.service.ts`.

### اولویت ۳ — Accepted / تصمیم مالک
8. **F-08**: رمزنگاری `carriers.nationalId` (اگر PII تلقی شود).
9. **F-11**: ارتقای vitest 4، NestJS 11، exceljs/uuid و حذف ignoreهای osv.
10. **F-13**: ماسک کد ملی راننده در نمای باربری (اختیاری).
11. **F-14/F-15**: pin digest در استقرار و healthcheck worker.

### بازاجرای تست و ابزارها
```bash
# تست امنیتی جدید
pnpm --filter @cb/api exec vitest run --project int test/security
# lint/typecheck
pnpm --filter @cb/api exec eslint test/security --max-warnings 0
pnpm --filter @cb/api exec tsc --noEmit
# ابزارها
pnpm audit --prod --audit-level high --registry=https://registry.npmjs.org
"$(go env GOPATH)/bin/osv-scanner" scan source --lockfile=pnpm-lock.yaml
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:latest detect --source=/repo --config=/repo/.gitleaks.toml -v
docker run --rm -t -v "$PWD/infra/zap:/zap/wrk:rw" ghcr.io/zaproxy/zaproxy:stable zap-baseline.py -t https://<DOMAIN> -r zap-report.html -J zap-report.json
```

---

## ۱۰. نتیجه‌گیری

معماری امنیتی P1–P3 در سطح ASVS L2 **قابل قبول** است: جداسازی tenant/carrier/driver در سرویس‌ها و با تست‌های IDOR پوشش داده شده، احراز هویت و چرخه‌ی نشست محافظه‌کارانه است، و ورودی‌ها/داده‌های حساس کنترل می‌شوند. دو شکاف Medium (SSE cross-carrier و PII در query log) و چند Low باقی است؛ هیچ‌کدام نیازمند بازطراحی نیستند و اصلاح‌های نقطه‌ای دارند. تا بسته شدن F-01/F-02 نمی‌توان گفت A01/A09 کاملاً مطابق ASVS L2 است.
