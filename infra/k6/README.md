# k6 — مجموعه بنچمارک سالن اعلام بار

این پوشه سناریوهای بار فاز ۴ (PLAN P4 / ایجنت N) را نگه می‌دارد. همه اسکریپت‌ها **k6 v0.5x** و
JavaScript خالص هستند (بدون import از npm) و از پوشهٔ `lib/` مشترک استفاده می‌کنند.

| سناریو | فایل | هدف |
|---|---|---|
| باز شدن سالن | `hall-open.js` | ۱۰۰۰ VU هم‌زمان؛ ورود، وضعیت سالن، فهرست بار، ثبت نوبت و انتخاب اولویت |
| مرور پیوسته | `browse.js` | بار خواندنی پیوسته روی وضعیت سالن، فهرست بار و رزروها |
| طوفان رزرو | `reserve-storm.js` | ۵۰ رزرو هم‌زمان روی **یک** واحد؛ دقیقاً یک موفقیت و بدون overbooking |

## ۰) پیش‌نیاز

```bash
docker compose -f infra/docker/compose.dev.yml up -d   # postgres + redis
pnpm db:migrate && pnpm db:seed
pnpm --filter @cb/api db:seed:bench                    # ۵۰ باربری، ۱۰۰۰ راننده، ۲۰۰ اعلام بار
pnpm dev                                               # API روی :4000
```

`db:seed:bench` را **بلافاصله قبل از هر اجرای k6** تکرار کنید. این اسکریپت:
- رانندگان با موبایل `09180000001..09180001000` و رمز پیش‌فرض `Driver@1234` می‌سازد
  (`BENCH_PASSWORD` و `BENCH_MOBILE_PREFIX` قابل تغییرند)،
- ۲۰۰ اعلام بار امروز با شماره‌های `900001..900200` و واحدهای `OPEN` می‌سازد،
- نوبت‌ها/رزروها/چرخش فلهٔ بنچ را ریست می‌کند و به دادهٔ دمو دست نمی‌زند،
- پنجرهٔ اولویت سالن کیسه‌ای را حدود ۶ ساعت باز نگه می‌دارد. اگر اجرای k6 دیرتر شد، seed را دوباره بزنید.

## ۱) متغیرهای محیطی

| متغیر | پیش‌فرض | توضیح |
|---|---|---|
| `BASE_URL` | `http://localhost:4000` | آدرس API از دید k6. داخل Docker: `http://host.docker.internal:4000` |
| `WEB_ORIGIN` | `http://localhost:3000` | باید با `WEB_ORIGIN` خود API یکی باشد (بررسی CSRF) |
| `DRIVERS` | `1000` | تعداد راننده‌های seed شده |
| `BENCH_PASSWORD` | `Driver@1234` | رمز مشترک رانندگان بنچ |
| `BENCH_MOBILE_PREFIX` | `0918` | پیشوند موبایل بنچ (نباید `0912` باشد) |
| `USE_XFF` | `true` | به هر VU یک `X-Forwarded-For` یکتا می‌دهد |
| `RAMP_SECONDS` / `HOLD_SECONDS` | `30` / `90` | شکل موج `hall-open` |
| `BROWSE_VUS` / `BROWSE_SECONDS` | `200` / `120` | بار مرور پیوسته |
| `STORM_VUS` | `50` | تعداد رقبا در طوفان رزرو |

### محدودیت نرخ ورود و `X-Forwarded-For`

- ورود (`/api/auth/login`) سهمیهٔ **۵ درخواست در دقیقه به ازای (IP، شناسه)** و سهمیهٔ عمومی
  **۱۰۰ درخواست در ثانیه به ازای IP** دارد. رانندگان بنچ شناسهٔ یکتا دارند، پس سهمیهٔ ورود مشکلی
  نیست؛ اما اگر ۱۰۰۰ VU همه از یک IP بیایند، سهمیهٔ عمومی ۱۰۰/ثانیه باعث ۴۲۹ می‌شود.
- API طبق `configure-app.ts` به پروکسی‌های loopback/private اعتماد می‌کند و `req.ip` را از
  `X-Forwarded-For` می‌سازد. بنابراین `USE_XFF=true` (پیش‌فرض) به هر VU یک IP خصوصی یکتا می‌دهد
  (مدل ۱۰۰۰ کلاینت واقعی پشت nginx). این کار برای این بنچمارک لازم است.
- برای سنجش عمدیِ رفتار یک IP واحد: `-e USE_XFF=false` و انتظار ۴۲۹ را داشته باشید.
  این حالت برای اهداف PRD (۱۰۰۰ کاربر هم‌زمان) معتبر نیست.

## ۲) اجرا (Docker)

از ریشهٔ ریپو (PowerShell):

```powershell
docker run --rm -i -v "${PWD}\infra\k6:/scripts" grafana/k6 run `
  -e BASE_URL=http://host.docker.internal:4000 `
  -e WEB_ORIGIN=http://localhost:3000 `
  --summary-export=/scripts/results/hall-open.json `
  /scripts/hall-open.js
```

Git Bash / Linux:

```bash
docker run --rm -i -v "$PWD/infra/k6:/scripts" grafana/k6 run \
  -e BASE_URL=http://host.docker.internal:4000 \
  -e WEB_ORIGIN=http://localhost:3000 \
  --summary-export=/scripts/results/hall-open.json \
  /scripts/hall-open.js
```

به‌جای `hall-open.js` همین دستور را با `browse.js` یا `reserve-storm.js` اجرا کنید و نام فایل
خروجی را متناسب تغییر دهید. خروجی JSON در `infra/k6/results/<scenario>.json` ذخیره می‌شود
(این پوشه در git نادیده گرفته می‌شود). خلاصهٔ متنی k6 هم در همان ترمینال چاپ می‌شود.

## ۳) آستانه‌ها

| متریک | آستانه | معنی |
|---|---|---|
| `http_req_failed` | `< 1%` | خطاهای واقعی (۴xx غیرمنتظره و ۵xx) |
| `http_req_duration{type:read}` | `p(95) < 300ms` | هدف PRD §۷ برای خواندن‌ها |
| `http_req_duration{type:write}` | `p(95) < 500ms` | هدف PRD §۷ برای ثبت نوبت/رزرو |
| `checks` | `rate > 0.99` | صحت پاسخ‌ها (کد وضعیت و فیلدهای کلیدی) |
| `http_5xx` | `count == 0` | هیچ خطای سروری |
| `unexpected_status` | `count == 0` | هیچ ۴xx غیرمنتظره (۴۲۹، ۴۰۳، ۴۰۹ ناخواسته) |
| `reserve_success` (storm) | `count == 1` | دقیقاً یک برنده |
| `reserve_conflict` (storm) | شمارش می‌شود | بازنده‌ها باید ۴۰۹ بگیرند |

`reserve-storm` از `http.expectedStatuses(201, 409)` استفاده می‌کند تا ۴۰۹ بازنده‌ها «خطا»
حساب نشوند؛ در عوض `reserve_success` باید دقیقاً ۱ باشد و teardown مستقل بررسی می‌کند که
`openUnits == 0` و دقیقاً یک واحد `RESERVED` است.

## ۴) نکات و محدودیت‌ها

- اجرا روی **یک هاست** با Docker Desktop است؛ k6، API، Postgres و Redis منابع CPU/RAM را
  شریک‌اند. این عددها سقف مطلق نیستند، بلکه مقایسهٔ نسبی و کشف گلوگاه‌اند.
- build توسعه (`pnpm dev` / `nest start --watch`) است، نه build تولیدی. قبل از نتیجه‌گیری نهایی
  باید یک بار روی build تولیدی هم تکرار شود.
- `GET /driver/loads` در هر درخواست، چرخش فلهٔ باربری راننده را هم advance می‌کند
  (`advanceBulkTx` با advisory lock). این سنگین‌ترین مسیر خواندنی است و احتمالاً گلوگاه اصلی است؛
  سناریوی `browse` عمداً آن را شامل می‌شود.
- scheduler داخلی هر ۵ ثانیه همهٔ سالن‌های باز و همهٔ باربری‌های دارای بار GROUP را advance
  می‌کند. این بار پس‌زمینه در نتایج دیده می‌شود.
- جزئیات کامل سناریو، سخت‌افزار و نتایج در `docs/BENCHMARK-REPORT.md` است.
