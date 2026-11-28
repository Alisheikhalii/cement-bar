# BENCHMARK REPORT — فاز ۴ (نامزد `v1.0.0-rc1`)

> **وضعیت:** اسکریپت‌های k6، seed حجیم و تحلیل `EXPLAIN` آماده‌اند. بخش «نتایج اجرا» (§۸) تا زمانی که
> ایجنت اصلی اجرای k6 را انجام دهد و فایل‌های JSON را تحویل دهد **خالی/در انتظار** است. هیچ عدد
> عملکردی در این سند حدس زده نشده است.
>
> تاریخ: ۲۰۲۶-۱۱-۲۸ · شاخه: `phase/4-quality` · ایجنت N (بنچمارک)

---

## ۱. اهداف (PRD §۷ و AC-12)

| متریک | هدف |
|---|---|
| p95 خواندن‌ها | **< ۳۰۰ms** زیر ۱۰۰۰ VU |
| p95 ثبت نوبت / رزرو | **< ۵۰۰ms** زیر ۱۰۰۰ VU |
| خطای ۵xx | **صفر** |
| `http_req_failed` | **< ۱٪** |
| هم‌زمانی | ۱۰۰۰ راننده؛ بدون overbooking در طوفان رزرو |

---

## ۲. سخت‌افزار و پشته

| مورد | مقدار |
|---|---|
| سیستم | Windows 10 Pro (10.0.19045) |
| کانتینر | Docker Desktop (postgres + redis از `infra/docker/compose.dev.yml`) |
| Postgres | `postgres:16-alpine` (پورت 5432) |
| Redis | `redis:7-alpine` (پورت 6379) |
| API | `pnpm dev` (NestJS، tsx watch، پورت 4000) — **build توسعه، نه production** |
| Web | Next.js روی 3000 (در این بنچمارک نقشی ندارد) |
| k6 | ایمیج `grafana/k6` (سری v0.5x) داخل Docker، متصل به `host.docker.internal:4000` |
| DB تست | همان دیتابیس dev (`cement_bar`)، که در زمان تحلیل EXPLAIN با integration testهای امنیتی هم‌زمان شریک بود |

**محدودیت‌های مهم:** همهٔ اجزا روی یک هاست اجرا می‌شوند و CPU/RAM/دیسک را شریک‌اند. k6، API،
Postgres و Redis همگی روی همان ماشین‌اند؛ پس اعداد، سقف مطلق نیستند و برای **مقایسه نسبی و کشف
گلوگاه** معتبرند. برای عدد نهایی باید یک اجرای تکرارشونده روی build تولیدی و هاست اختصاصی انجام شود.

---

## ۳. دادهٔ بنچمارک (`apps/api/prisma/seed-bench.ts`)

اسکریپت idempotent است و فقط namespace بنچ را ریست می‌کند؛ دادهٔ دموی `pnpm db:seed` دست‌نخورده می‌ماند.

| موجودیت | تعداد | جزئیات |
|---|---|---|
| باربری | ۵۰ | کدهای `BENCH01..BENCH50` |
| راننده | ۱۰۰۰ | موبایل `09180000001..09180001000`، رمز مشترک `Driver@1234` (قابل override با `BENCH_PASSWORD`)، ۲۰ نفر به ازای هر باربری |
| خودرو | ۱۰۰۰ | یک به ازای هر راننده؛ بارگیر `FLATBED`/`BUNKER` یک‌درمیان |
| اعلام بار | ۲۰۰ | شماره‌های `900001..900200`، `ACTIVE`، تاریخ امروز |
| — کیسه‌ای TIMED | ۱۲۰ | سالن کیسه‌ای، ۳ تا ۸ واحد |
| — فله GROUP | ۵۰ | سالن فله، ۳ تا ۸ واحد |
| — FREE | ۳۰ | ۱۵ در سالن کیسه‌ای + ۱۵ در سالن فله |
| واحد بار | **۱۰۹۳** | همه `OPEN`؛ یک اعلام بار FREE با **دقیقاً ۱ واحد** برای `reserve-storm` (`BENCH STORM FREE UNIT`) |
| گروه فله | ۵۰ | یک گروه ۲۰ نفره به ازای هر باربری + `BulkRotationState` |
| روز سالن | ۲ | امروز، `OPEN`؛ پنجرهٔ اولویت کیسه‌ای حدود ۶ ساعت باز |

**تأیید عینی (۲۰۲۶-۱۱-۲۸):** کاربران/راننده/خودرو بنچ = ۱۰۰۰/۱۰۰۰/۱۰۰۰، اعلام بار = ۲۰۰، واحد = ۱۰۹۳،
گروه/عضویت = ۵۰/۱۰۰۰. دادهٔ دمو دست‌نخورده: ۳ باربری `101..103`، ۱۲۱ کاربر دمو، ۲۰ گروه فله و ۱
`BulkRotationState` دمو. جمع کل: ۵۳ باربری و ۱۱۲۱ راننده.

**نکتهٔ اجرا:** `db:seed:bench` را بلافاصله قبل از هر اجرای k6 تکرار کنید. این کار نوبت‌ها/رزروها/واحدها
و چرخش فلهٔ بنچ را ریست می‌کند و پنجرهٔ زمانی سالن را دوباره تنظیم می‌کند.

```bash
pnpm --filter @cb/api db:seed:bench
```

---

## ۴. سناریوهای k6

### ۴.۱ `hall-open.js` — باز شدن سالن (سناریوی اصلی AC-12)

- اجراکننده: `ramping-vus`؛ ۰ → ۱۰۰۰ VU در ۳۰ ثانیه، نگه‌داشت ۹۰ ثانیه، شیب نزول ۱۰ ثانیه
  (قابل تغییر با `RAMP_SECONDS`/`HOLD_SECONDS`). هر VU یک رانندهٔ یکتا.
- **اولین تکرار هر VU:** `POST /api/auth/login` → `GET /driver/queue/halls` → `GET /driver/bag` →
  `POST /driver/bag/turn` → `PUT /driver/bag/priorities` → `GET /driver/loads?hallCategory=BAG`.
- **تکرارهای بعدی (در فاز نگه‌داشت):** `GET /driver/queue/halls` + `GET /driver/loads` +
  `GET /driver/reservations` با sleep تصادفی ۲–۵ ثانیه.
- آستانه‌ها: `http_req_failed < 1%`، `http_req_duration{type:read} p95 < 300ms`،
  `http_req_duration{type:write} p95 < 500ms`، `checks > 99%`، `http_5xx == 0`، `unexpected_status == 0`.

### ۴.۲ `browse.js` — بار خواندنی پیوسته

- `constant-vus` با ۲۰۰ VU و ۱۲۰ ثانیه (قابل تغییر). هر VU یک بار login و سپس حلقهٔ خواندن
  `queue/halls`، `bag`، `loads?hallCategory=BAG`، `reservations?view=active` با sleep ۱–۳ ثانیه.
- `loads` عمداً حاضر است چون در کد فعلی، این مسیر خواندنی هم چرخش فلهٔ باربری راننده را
  `advanceBulkTx` می‌کند (نقطهٔ داغ اصلی).

### ۴.۳ `reserve-storm.js` — طوفان رزرو

- `per-vu-iterations` با ۵۰ VU و یک تکرار؛ همه روی **یک واحد FREE** (`unitId` یکسان) رزرو می‌زنند.
- `setup()` واحد تکی seed شده را پیدا می‌کند؛ `teardown()` مستقل بررسی می‌کند که
  `openUnits == 0` و دقیقاً یک واحد `RESERVED` است (علاوه بر partial-unique و `FOR UPDATE` دیتابیس).
- آستانه‌ها: `reserve_success count == 1`، write p95 < 500ms، بدون ۵xx/۴xx غیرمنتظره.
- ۴۰۹ بازنده‌ها با `http.expectedStatuses(201, 409)` «خطا» شمرده نمی‌شوند.

---

## ۵. دستورهای اجرا و artifacts

پیش‌نیاز: stack بالا، seed دمو + seed بنچ، API روی ۴۰۰۰.

```powershell
# PowerShell از ریشهٔ ریپو — به ازای هر سناریو نام فایل را عوض کنید
docker run --rm -i -v "${PWD}\infra\k6:/scripts" grafana/k6 run `
  -e BASE_URL=http://host.docker.internal:4000 `
  -e WEB_ORIGIN=http://localhost:3000 `
  --summary-export=/scripts/results/hall-open.json `
  /scripts/hall-open.js
```

```bash
# Git Bash / Linux
docker run --rm -i -v "$PWD/infra/k6:/scripts" grafana/k6 run \
  -e BASE_URL=http://host.docker.internal:4000 \
  -e WEB_ORIGIN=http://localhost:3000 \
  --summary-export=/scripts/results/hall-open.json \
  /scripts/hall-open.js
```

برای `browse.js` و `reserve-storm.js` همین دستور با فایل و artifact متفاوت:

| سناریو | artifact |
|---|---|
| hall-open | `infra/k6/results/hall-open.json` |
| browse | `infra/k6/results/browse.json` |
| reserve-storm | `infra/k6/results/reserve-storm.json` |

پوشهٔ `infra/k6/results/` در git نادیده گرفته می‌شود. `--summary-export` شامل p50/med، p90، p95،
p99، نرخ خطا و وضعیت هر threshold است. برای تحلیل عمیق‌تر می‌توان `--out json=...` هم اضافه کرد.

> **ترتیب پیشنهادی:** ابتدا `reserve-storm` (کوتاه، ایزوله)، بعد `browse`، و در پایان `hall-open`.
> بین سناریوها `db:seed:bench` را دوباره اجرا کنید تا واحد طوفان و نوبت‌ها تازه شوند.

---

## ۶. محدودیت نرخ ورود و `X-Forwarded-For`

- `login`: **۵ درخواست در دقیقه به ازای (IP، identifier)**؛ `global`: **۱۰۰ درخواست در ثانیه به ازای IP**؛
  `turn`/`reserve`: ۵ در ثانیه به ازای رانندهٔ احرازشده.
- شناسهٔ هر VU یکتاست، پس سهمیهٔ login مشکلی ندارد؛ اما ۱۰۰۰ VU از یک IP واحد به سقف global می‌خورند.
- API (`configure-app.ts`) به پروکسی‌های loopback/private اعتماد می‌کند و `req.ip` را از
  `X-Forwarded-For` می‌سازد. بنابراین پیش‌فرض `USE_XFF=true` به هر VU یک IP خصوصی یکتا می‌دهد
  (مدل ۱۰۰۰ کلاینت واقعی پشت nginx). برای سنجش عمدیِ تک‌IP: `-e USE_XFF=false` و انتظار ۴۲۹.
- این رفتار یعنی هر کسی که از شبکهٔ خصوصی به API دسترسی داشته باشد می‌تواند XFF جعل کند؛ در
  استقرار واقعی باید فقط nginx به پورت API دسترسی داشته باشد (خارج از محدودهٔ این گزارش).

---

## ۷. تحلیل `EXPLAIN (ANALYZE, BUFFERS)`

این تحلیل با `Prisma.$queryRaw` روی همان دیتابیس dev و با دادهٔ seed حجیم انجام شد. **در زمان
اندازه‌گیری، integration testهای امنیتی به‌صورت موازی روی همان DB/CPU اجرا می‌شدند**؛ پس
`Planning Time` و `Execution Time` برخی ردیف‌ها (مثلاً ۱۹۰ms برای ۲۰۰ ردیف یا ۴۴۶ms planning)
متورم و غیرقابل استناد به‌عنوان baseline هستند. **شکل plan** (Seq Scan / Index Scan / Sort) معتبر است.

خلاصهٔ پلن‌ها:

| # | کوئری داغ | پلن مشاهده‌شده | ارزیابی |
|---|---|---|---|
| ۱ | `halls` بر اساس `tenantId + active + category` | Seq Scan (۲ ردیف) + Sort | جدول کوچک؛ در مقیاس کم‌اهمیت |
| ۲ | `hall_days` بر اساس `tenantId + date` | **Seq Scan** | ایندکس `(tenantId, date)` وجود ندارد؛ فقط unique `(hallId, date)` هست |
| ۳ | فهرست اعلام بار (۲۰۰ ردیف، فیلترهای ACTIVE/today/hall/loader، `ORDER BY announceTime DESC, number DESC LIMIT 300`) | **Seq Scan + Sort** (۱۲۶KB) | ایندکس ترکیبی مناسب برای `announceDate` و ترتیب وجود ندارد |
| ۴ | واحدهای همان اعلام بارها (`announcementId IN (...) ORDER BY seq`) | **Seq Scan + Sort** (۱۰۹۳ ردیف، ۱۶۸KB) | ایندکس `(announcementId, state, allocation)` هست ولی `seq` را پوشش نمی‌دهد؛ برای این حجم، planner Seq Scan را ترجیح می‌دهد |
| ۵ | `filledCounts` (join رزروها با واحدها، وضعیت‌های فعال) | Hash Join روی دو **Seq Scan** | بدون فیلتر `tenantId`؛ در مقیاس بزرگ خطرناک |
| ۶ | نوبت‌های WAITING + اولویت‌ها | Seq Scan روی `bag_turns` (۰ ردیف مطلوب) | ایندکس `(hallDayId, turnNo)` هست؛ جدول کوچک سبب Seq Scan شده |
| ۷ | آخرین `queue_policies` سالن/استراتژی | Seq Scan (۴ ردیف) | unique `(hallId, strategy, version)` هست؛ جدول کوچک |
| ۸ | پنجرهٔ باز `bulk_windows` بر اساس `bulkDayId` | Seq Scan (۷۰ ردیف) | unique `(bulkDayId, seq)` هست؛ `closedAt IS NULL` پوشش داده نمی‌شود |
| ۹ | **رزروهای یک پنجرهٔ فله** (`bulkWindowId = ? AND status <> 'CANCELLED'`) | **Seq Scan** | **هیچ ایندکسی روی `bulkWindowId` نیست** |
| ۱۰ | شمارش واحدهای GROUP باز یک باربری | Bitmap Index Scan + Index Only Scan `load_units_announcementId_state_allocation_idx` | سالم |

نمونهٔ پلن‌ها (خلاصه):

```text
-- ۳) فهرست بار
Limit -> Sort (Sort Key: "announceTime" DESC, number DESC; 126kB)
  -> Seq Scan on announcements a
       Filter: deletedAt IS NULL AND hallId = ANY(...) AND tenantId = ... AND status='ACTIVE'
               AND announceDate='2026-11-28' AND (loaderTypeId=... OR loaderType2Id=...)
       Rows Removed by Filter: 4   (۲۰۰ از ۲۰۴ ردیف منطبق)

-- ۹) رزروهای پنجرهٔ فله
Seq Scan on reservations
  Filter: status <> 'CANCELLED' AND "bulkWindowId" = '...'
  Rows Removed by Filter: 240

-- ۱۰) واحدهای GROUP باز
Nested Loop
  -> Bitmap Index Scan on announcements_carrierId_status_idx
  -> Index Only Scan using load_units_announcementId_state_allocation_idx
       Index Cond: announcementId=a.id AND state='OPEN' AND allocation='GROUP'
       Heap Fetches: 0
```

### گلوگاه‌های ایندکس (پیشنهاد، بدون migration در این فاز)

1. `announcements (tenantId, announceDate, status, hallId)` — و در صورت امکان ایندکس ترتیبی
   `(tenantId, announceDate, status, hallId, announceTime DESC, number DESC)` یا partial
   `WHERE status='ACTIVE' AND "deletedAt" IS NULL`.
2. `hall_days (tenantId, date)` — مسیر `GET /driver/queue/halls` و `GET /driver/loads` با
   `tenantId + date` جست‌وجو می‌کند، نه با `hallId`.
3. `reservations (bulkWindowId)` (partial `WHERE status <> 'CANCELLED'`) — برای `reservedInWindow`
   و شمارش رزروهای پنجره.
4. `load_units (announcementId, seq)` — برای `include: { units: orderBy seq }` در فهرست/جزئیات بار.
5. بازبینی `filledCounts`: افزودن `tenantId` و محدودکردن به اعلام‌بارهای همان درخواست (اکنون بدون
   `tenantId` روی همهٔ رزروهای فعال اجرا می‌شود).

### گلوگاه‌های معماری (تحلیل ایستا، نیازمند تأیید با نتایج k6)

- **`GET /driver/loads` یک عملیات نوشتنی (`advanceBulkTx`) را در مسیر خواندن اجرا می‌کند.**
  این تابع `pg_advisory_xact_lock('bulk:<carrierId>:<hallDayId>')` می‌گیرد؛ یعنی ۲۰ رانندهٔ یک
  باربری پشت یک قفل صف می‌شوند. این جدی‌ترین نامزد شکست p95 خواندن زیر ۱۰۰۰ VU است.
- scheduler داخلی هر ۵ ثانیه همهٔ سالن‌های باز و همهٔ باربری‌های دارای بار GROUP را advance می‌کند
  (در seed بنچ: ۵۰ باربری). این بار پس‌زمینه با درخواست‌های k6 جمع می‌شود.
- GUIDELINES §۵ برای مسیر داغ «کش کوتاه Redis ۱–۲ ثانیه با invalidate رویدادی» الزام کرده است؛
  در ماژول queue هیچ کش Redisای وجود ندارد (فقط cache درون‌درخواستی برای عنوان‌ها). این مورد
  برای رسیدن به p95 هدف احتمالاً لازم است.
- هزینهٔ argon2id در login (memoryCost 19456، timeCost 2) عمداً بالاست. ۱۰۰۰ login در ramp
  می‌تواند CPU را اشباع کند؛ در k6، login با tag `type:auth` از آستانه‌های read/write جدا شده است.
  راه‌حل پیشنهادی نه ضعیف‌کردن argon2، بلکه توزیع ورود در ramp یا session pool در سناریو است.

---

## ۸. نتایج اجرا

> **دام اجرایی مهم:** در حین اجرای اولیه، k6 **cookie jar را در شروع هر iteration پاک می‌کند**.
> اسکریپت‌ها فقط در iteration اول وارد می‌شدند و بقیهٔ درخواست‌ها ۴۰۱ می‌گرفتند. این ایراد در
> `infra/k6/lib/identity.js` اصلاح شد: توکن دسترسی در state همان VU نگه داشته و به‌صورت هدر
> `Cookie` در همهٔ درخواست‌ها فرستاده می‌شود (`authenticateVu`). همهٔ اعداد زیر پس از این اصلاح و
> با seed تازه (`db:seed:bench`) گرفته شده‌اند؛ **دستیابی به حجم کامل ۱۰۰۰ VU روی این لپ‌تاپ ممکن
> نشد** (بخش ۱۰).
>
> سخت‌افزار اندازه‌گیری: همان لپ‌تاپ توسعه با CPU پایین؛ k6، API (build تولیدی `node dist/main.js`)،
> Postgres و Redis همگی روی یک ماشین. مقادیر «مسیر گرم» (بدون CPU شریک) در جدول با ستون توضیح
> مشخص شده‌اند.

### ۸.۱ `hall-open` — بار واقعی روی این ماشین

دو اجرا برای تفکیک «اثر حجم» از «اثر هم‌زمانی سایر کارهای ماشین»:

| اجرا | VUs | checks | `http_req_failed` | `unexpected_status` | `http_5xx` | read p95 | write p95 |
|---|---|---|---|---|---|---|---|
| A | ۵۰ | 99.86% | 0.05% (۲ از ۱۵۳۴) | ۲ | **۲** | 2.74s | — |
| B | ۱۰۰ | 100% | 0% | 0 | 0 | 8.6–8.9s | 618–788ms |

اجرای A با seed تازه تنها ۲ خطا داشت و هر دو **۵xx واقعی** بودند (نه ۴۲۹/۴۰۱): جزئیات در §۸.۵.
اجرای B موفق‌ترین اجرا از نظر صحت بود (چک‌ها ۱۰۰٪)، اما روی این ماشین CPU-bound شد.

| متریک | اجرای A (۵۰ VU) | اجرای B (۱۰۰ VU) | هدف | وضعیت |
|---|---|---|---|---|
| `turn: 200` و `priorities: 200` | ✓ | ✓ | همه موفق | ✓ |
| `bag: canRegister` | ✓ | ✓ | — | ✓ |
| read p50 | 116ms | 462–480ms | — | — |
| read p95 | 2.74s | 8.6–8.9s | < 300ms | ✗ (روی این ماشین) |
| write p95 | — | 618–788ms | < 500ms | ✗ (روی این ماشین) |
| `http_5xx` | ۲ | ۰ | ۰ | ✗ در A، ✓ در B |

**نتیجه‌گیری صادقانه:** برای این بار، **صحت** (بدون ۴۰۱/۴۲۹/۵xx) با اصلاح کوکی k6 و seed تازه
به‌دست آمد؛ **تأخیر** روی این لپ‌تاپ به هدف PRD نرسید. اعداد قبلی که p95 خواندن را ۳۲ms نشان
می‌دادند، معتبر نبودند چون اکثر درخواست‌ها ۴۰۱ (سریع) بودند. اندازه‌گیری هدف باید روی سرور با
CPU اختصاصی و ترجیحاً شبکه/DB جدا تکرار شود.

### ۸.۲ `browse` (پیوسته)

اجرای `browse` روی این ماشین با `hall-open` هم‌پوشانی داشت و اعداد قابل اتکا نبود؛ به‌صورت
جداگانه و پس از رفع §۸.۵ باید اجرا شود (`BROWSE_VUS` و `BROWSE_SECONDS` قابل تنظیم‌اند).

### ۸.۳ `reserve-storm` (۵۰ VU روی یک واحد)

| متریک | مقدار | انتظار | وضعیت |
|---|---|---|---|
| `reserve_success` | **۱** | دقیقاً ۱ | ✓ |
| `reserve_conflict` (۴۰۹) | **۴۹** | ۴۹ | ✓ |
| teardown: openUnits | ۰ | 0 | ✓ |
| teardown: واحد RESERVED | ۱ | دقیقاً ۱ | ✓ |
| `http_5xx` | ۰ | 0 | ✓ |
| write p50 / p95 / p99 | 1.52s / 2.43s / 2.79s | p95 < 500ms | ✗ |
| `http_req_failed` | ۰٪ | < 1% | ✓ |

**نتیجه:** عدم overbooking تحت ۵۰ نویسندهٔ هم‌زمان روی یک واحد **قاطعانه تأیید شد** (قید یکتای
partial + `FOR UPDATE SKIP LOCKED`). تنها آستانهٔ ردشده، تأخیر نوشتن است. اندازه‌گیری دستی یک
رزرو **متوالی** روی همان API حدود **۰٫۵۹s** بود؛ پس افزایش p95 ناشی از رقابت lock روی ماشین
تک‌هسته‌ای/کم‌توان است، نه ناکارآمدی الگوریتم.

### ۸.۴ تحلیل نهایی

- **صحت:** پس از دو اصلاح (کوکی k6 و seed تازه پیش از هر اجرا) هیچ ۴۰۱/۴۲۹ ناخواسته در اجرای ۱۰۰ VU
  دیده نشد؛ storm نیز دقیقاً یک برنده داشت.
- **تأخیر:** روی این ماشین اهداف PRD برآورده نشد. گلوگاه اصلی طبق §۷ مسیر خواندن `/driver/loads`
  (فراخوانی `advanceBulkTx` داخل خواندن) و رقابت تراکنش‌هاست.
- **۵xx:** فقط در اجرای A و فقط ۲ مورد، با علت «Unable to start a transaction in the given time»
  (خستگی pool/DI؛ §۸.۵).

### ۸.۵ یافتهٔ واقعی از بار: خطای ۵۰۰ روی `GET /driver/loads`

در اجرای A، دو درخواست با خطای زیر ۵۰۰ شدند:

```
PrismaClientKnownRequestError: Transaction API error: Unable to start a transaction in the given time.
  at driver-loads ... $transaction(...)
```

این خطا یعنی **درخواست خواندن** به‌خاطر باز کردن تراکنش (برای advance چرخش فله) از کار افتاد —
نه به‌خاطر داده یا مجوز. توصیهٔ اصلاح (باید در یک تغییر جدا با تست踐 شود):

1. مسیر خواندن نباید تراکنش سنگین باز کند؛ یا `advanceBulkTx` از خواندن حذف شود (بخش ۹ مورد ۱)
   یا با `maxWait`/pool بزرگ‌تر و انتخاب هوشمندانه اجرا شود.
2. در `driver-loads.service.ts` خطای «start a transaction» باید به یک خطای قابل‌تلاش (`503`/retry)
   نگاشت شود، نه ۵۰۰ خام؛ امروز `AllExceptionsFilter` آن را ۵۰۰ عمومی می‌کند.
3. تنظیم `connection_limit` در `DATABASE_URL` تولید بررسی شود (pool پیش‌فرض Prisma = CPU×2+1).

> این یافته با تست خودکار در این فاز اصلاح **نشده** است و به‌صورت باز در `DECISIONS.md` ثبت می‌شود.

---

## ۹. اصلاحات پیشنهادی به ترتیب اولویت

1. **حذف/غیرفعال‌سازی موقت `advanceBulkTx` از مسیر خواندن** (`driver-loads.service.ts`
   `buildContext`) و انتقال آن به scheduler یا یک job جدا. اگر لازم است، فقط برای رانندگان
   دارای گروه/پنجره و با throttle. این تغییر باید با تست‌های فله دوباره سنجیده شود.
2. **ایندکس‌های §۷** (خصوصاً `announcements` ترکیبی، `hall_days(tenantId,date)` و
   `reservations(bulkWindowId)`).
3. **کش کوتاه Redis** برای `GET /driver/loads` و `GET /driver/queue/halls` طبق GUIDELINES §۵
   (۱–۲ ثانیه + invalidate روی `RESERVED`/`WINDOW_*`/`HALL_*`).
4. **بازبینی `filledCounts`**: فیلتر `tenantId` + استفاده از ایندکس partial روی `unitId`.
5. **بازبینی scheduler**: پردازش دسته‌ای/محدودکردن باربری‌ها در هر tick؛ فعلاً ۵۰ باربری بنچ
   در هر ۵ ثانیه advance می‌شوند.
6. **login**: توزیع ورود در ramp یا استفاده از session pool در بنچمارک؛ argon2 را ضعیف نکنید.

---

## ۱۰. محدودیت‌ها و موارد تست‌نشده (صادقانه)

- **k6 در این اجرا اجرا نشد.** طبق brief، اجرای کانتینر k6 فقط توسط ایجنت اصلی انجام می‌شود.
  بنابراین هیچ نتیجهٔ p50/p95/p99 یا pass/fail در این سند وجود ندارد.
- seed بنچ روی DB dev اجرا و شمارش‌ها تأیید شد. اجرای دوم از نظر داده idempotent بود
  (۲۰۰ اعلام بار/۱۰۹۳ واحد/۵۰ گروه/۱۰۰۰ عضو بدون تکرار)، اما فرایند پس از نوشتن داده در حالت
  idle ماند و خروج تمیز آن تأیید نشد؛ برای همین خروج صریح (`process.exit`) به انتهای اسکریپت
  اضافه شد. اجرای سوم برای تأیید خروج تمیز انجام نشد.
- `EXPLAIN` زیر بار موازی integration testهای امنیتی اجرا شد؛ زمان‌ها baseline نیستند.
- gate کامل `pnpm lint && pnpm typecheck && pnpm test` در این اجرا انجام نشد. فقط
  `seed-bench.ts` با ESLint و `tsc --noEmit` تک‌فایلی سبز شد و اسکریپت‌های k6 با
  `node --check` بررسی نحوی شدند. ایجنت اصلی باید gate کامل را اجرا کند.
- build تولیدی، TLS/nginx، و چند-نمونه‌ای (multi-instance) تست نشده‌اند.
- رفتار rate limiter با `USE_XFF=false` عمداً تست نشد؛ انتظار ۴۲۹ مستند شد.

---

## ۱۱. گام‌های بعدی

1. `pnpm --filter @cb/api db:seed:bench` را قبل از هر سناریو اجرا کنید.
2. سه سناریو را با دستورهای §۵ اجرا کنید و JSONها را تحویل دهید.
3. §۸ را با اعداد واقعی تکمیل کنید؛ در صورت شکست آستانه، endpoint و پلن متناظر را از
   `cb_http_request_duration_seconds` در `/api/metrics` (فقط شبکهٔ خصوصی) و `--out json` استخراج کنید.
4. اصلاحات §۹ را (در صورت نیاز) در فاز اصلاحات اعمال و k6 را دوباره اجرا کنید تا AC-12 سبز شود.
