# RUNBOOK — نصب، به‌روزرسانی، بازگردانی و عملیات cement-bar

> این سند برای مالک/اپراتور سرور نوشته شده است: از صفر روی یک سرور Ubuntu در ایران نصب می‌کند، به‌روزرسانی و rollback انجام می‌دهد، بک‌آپ می‌گیرد و بازیابی می‌کند. همه دستورها با مسیرهای همین مخزن هم‌خوان‌اند.
>
> **قرارداد نام‌ها:** دامنه `bar.example.ir`، تگ `v1.0.0-rc1`، مسیر نصب `/opt/cement-bar` و کاربر `deploy` را در دستورها جای‌گذاری کنید.
>
> **قانون طلایی:** اسکریپت‌ها را همیشه با `bash` اجرا کنید (`bash infra/scripts/deploy.sh ...`). بیت اجرا در بعضی cloneها حفظ نمی‌شود و `bash` این مشکل را دور می‌زند.

---

## ۰. خلاصه سریع (مسیر پیشنهادی)

```bash
# 1) روی سرور، بعد از نصب Docker و تنظیم DNS/UFW:
sudo -iu deploy
cd /opt/cement-bar
git clone https://github.com/Alisheikhalii/cement-bar.git .
git fetch --tags && git checkout v1.0.0-rc1

# 2) ساخت فایل رازها (دامنه و تگ خودتان):
bash infra/scripts/gen-secrets.sh --domain bar.example.ir --tag v1.0.0-rc1 \
  --out infra/docker/.env.prod

# 3) تصاویر: یا از GHCR بکشید یا tarball آفلاین را load کنید (بخش ۴)
bash infra/scripts/deploy.sh --pull --tag v1.0.0-rc1

# 4) اولین گواهی TLS (اگر Let's Encrypt در دسترس است):
bash infra/scripts/deploy.sh --tag v1.0.0-rc1 --init-cert admin@bar.example.ir

# 5) ساخت tenant و اولین اپراتور کارخانه:
bash infra/scripts/bootstrap-admin.sh --username factory
# خروجی PUBLIC_TENANT_ID=<uuid> را در .env.prod بگذارید و دوباره deploy کنید.

# 6) بررسی:
curl -fsS https://bar.example.ir/api/healthz
curl -fsS https://bar.example.ir/api/readyz
```

اگر Let's Encrypt در دسترس نیست، بخش ۳.۲ (گواهی تجاری) را بخوانید.

در شل عملیات، یک بار این تابع را تعریف کنید تا دستورهای کوتاه `dc ...` در ادامه سند کار کنند:

```bash
cd /opt/cement-bar
dc() { docker compose -f infra/docker/compose.prod.yml --env-file infra/docker/.env.prod "$@"; }
dc ps
```

---

## ۱. پیش‌نیازها

### ۱.۱ سرور

| مورد | حداقل | پیشنهادی |
|---|---|---|
| سیستم‌عامل | Ubuntu 22.04 یا 24.04 (amd64) | Ubuntu 24.04 LTS |
| CPU | ۲ vCPU | ۴ vCPU |
| RAM | ۴ GB + ۲ GB swap | ۸ GB |
| دیسک | ۴۰ GB SSD | ۸۰ GB SSD |
| شبکه | پورت‌های 80/443 باز، DNS قابل تنظیم | همان + مانیتورینگ خارجی |

جمع memory limit سرویس‌ها در `compose.prod.yml` حدود ۱٫۷ GB است (postgres 512m، redis 160m، api 448m، worker 224m، web 288m، nginx 64m؛ certbot 64m و backup 128m فقط در profileهای خودشان). این پروفایل ۲ گیگ برای سرور ۲ GB تنظیم شده؛ روی ۴ GB+ می‌توانید مقادیر را به نسخهٔ قبلی (postgres 1g، api 768m، ...) برگردانید — تغییر در یک commit جداگانه است. با این حال swap ۴ GB و پایش مصرف الزامی است. تصاویر release فقط `linux/amd64` هستند؛ سرور ARM بدون build محلی پشتیبانی نمی‌شود.

### ۱.۲ نصب پایه Ubuntu

```bash
sudo apt update
sudo apt install -y ca-certificates curl gnupg git ufw openssl
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
  | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
docker compose version      # باید v2.x باشد
```

اگر دسترسی به `download.docker.com`/Docker Hub از سرور ایران برقرار نیست، بسته‌های Docker را از آینه داخلی معتبر یا با انتقال فایل `.deb` نصب کنید و **امضای بسته‌ها را بررسی کنید**. نصب Docker از اسکریپت `get.docker.com` توصیه نمی‌شود.

### ۱.۳ کاربر غیر root و مسیرها

```bash
sudo adduser --disabled-password --gecos "" deploy
sudo usermod -aG docker deploy
sudo mkdir -p /opt/cement-bar /var/backups/cement-bar /var/log/cement-bar
sudo chown -R deploy:deploy /opt/cement-bar /var/backups/cement-bar /var/log/cement-bar
sudo -iu deploy
id                         # باید گروه docker را نشان دهد
```

> عضویت در گروه `docker` معادل دسترسی root است. کاربر `deploy` را فقط برای این سرویس استفاده کنید و ورود SSH آن را با کلید محدود کنید.

### ۱.۴ DNS

رکورد A دامنه باید به IP عمومی سرور اشاره کند:

```bash
dig +short A bar.example.ir
# باید همان IP سرور باشد
```

اگر IPv6 دارید و nginx روی IPv6 گوش می‌دهد، رکورد AAAA را هم درست تنظیم کنید؛ در غیر این صورت AAAA را حذف کنید. قبل از نصب، TTL را روی ۳۰۰ ثانیه بگذارید تا تغییرات سریع اعمال شود.

### ۱.۵ فایروال

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
sudo ss -lntp | grep -E ':(80|443|22)\b'
```

فقط 80/443/22 باید از بیرون باز باشند. پورت‌های 5432 (Postgres)، 6379 (Redis)، 3000 (web) و 4000 (api) در compose منتشر **نشده‌اند** و روی شبکه `internal` هستند.

> نکته Docker: پورت‌های published docker از زنجیره INPUT در UFW عبور نمی‌کنند و در زنجیره `DOCKER-USER` قرار می‌گیرند. چون این پروژه فقط 80/443 را publish می‌کند مشکل عملی ندارد؛ اگر خواستید سخت‌گیرتر باشید:
> ```bash
> sudo iptables -I DOCKER-USER -p tcp --dport 5432 -j DROP
> sudo iptables -I DOCKER-USER -p tcp --dport 6379 -j DROP
> ```
> این قواعد را با `iptables-persistent` ماندگار کنید.

### ۱.۶ ساعت و timezone

```bash
sudo timedatectl set-timezone UTC
sudo systemctl enable --now systemd-timesyncd
timedatectl status
date -u
```

DB و کانتینرها با UTC کار می‌کنند؛ منطق «روز کاری» با `BUSINESS_TIMEZONE=Asia/Tehran` در برنامه اعمال می‌شود. ساعت میزبان باید sync باشد وگرنه پنجره‌های نوبت‌دهی جابه‌جا می‌شوند.

---

## ۲. رازها و فایل `.env.prod`

### ۲.۱ ساخت فایل

```bash
cd /opt/cement-bar
bash infra/scripts/gen-secrets.sh --domain bar.example.ir --tag v1.0.0-rc1 \
  --out infra/docker/.env.prod
ls -l infra/docker/.env.prod        # باید -rw------- (600) باشد
```

`gen-secrets.sh` مقادیر تصادفی قوی (base64/hex) تولید می‌کند و فایل را با مود 600 می‌نویسد. اگر فایل موجود باشد بدون `--force` بازنویسی نمی‌شود. برای بازتولید دستی یک کلید:

```bash
openssl rand -base64 48     # JWT secrets
openssl rand -base64 32     # FIELD_ENCRYPTION_KEY / FIELD_HASH_KEY (32 bytes)
openssl rand -hex 24        # پسورد Postgres/Redis
```

### ۲.۲ متغیرهای لازم

| متغیر | معنا | نکته چرخش |
|---|---|---|
| `TAG` | تگ ایمیج‌های api/web | همیشه تگ release (مثل `v1.0.0-rc1`)؛ از `latest` استفاده نکنید. |
| `DOMAIN` | دامنه دقیق سرویس | در nginx، گواهی TLS و `WEB_ORIGIN` استفاده می‌شود. تغییر آن = گواهی و DNS جدید. |
| `IMAGE_PREFIX` | پیشوند ایمیج در GHCR | پیش‌فرض `ghcr.io/alisheikhalii`. اگر مخزن را fork کردید، مالک lowercase را بگذارید. |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | ورود Postgres | پسورد قوی و hex (URL-safe). چرخش: `ALTER USER` + به‌روزرسانی `DATABASE_URL` + `deploy.sh`. |
| `REDIS_PASSWORD` | AUTH ردیس | در `REDIS_URL` هم باید همان باشد. چرخش: `CONFIG SET requirepass`/restart + `REDIS_URL`. |
| `DATABASE_URL` | اتصال api/worker به Postgres | نام سرویس `postgres` (نه localhost). پسورد باید URL-encode شود؛ gen-secrets از hex استفاده می‌کند. |
| `REDIS_URL` | اتصال api/worker به Redis | قالب `redis://:<password>@redis:6379`. |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | امضای توکن‌ها (حداقل ۳۲ بایت) | چرخش = خروج همه کاربران و بی‌اعتبار شدن refreshها. |
| `FIELD_ENCRYPTION_KEY` | کلید AES-256-GCM برای کد ملی/شبا (۳۲ بایت base64) | **هرگز گم/عوض نشود.** بدون آن داده رمزنگاری‌شده قابل بازیابی نیست. نسخه آفلاین رمزنگاری‌شده نگه دارید. |
| `FIELD_HASH_KEY` | HMAC برای hash جستجوپذیر کد ملی (حداقل ۱۶ بایت) | چرخش، جستجو/تشخیص تکراری رکوردهای قبلی را می‌شکند و نیاز به مهاجرت داده دارد. |
| `COOKIE_SECURE` | کوکی فقط روی HTTPS | در prod باید `true` باشد. `false` یعنی کوکی احراز هویت روی HTTP ارسال می‌شود. |
| `UPLOAD_DIR` | مسیر فایل‌های روزانه داخل کانتینر | باید `/app/uploads` و روی volume باشد؛ تغییر مسیر بدون volume = از دست رفتن فایل‌ها. |
| `BUSINESS_TIMEZONE` | منطقه زمانی منطق روز | `Asia/Tehran`. تغییر آن تعریف «امروز» و پنجره‌ها را عوض می‌کند. |
| `PUBLIC_TENANT_ID` | UUID tenant برای `/api/public/*` | پس از `bootstrap-admin.sh` پر کنید. خالی = قدیمی‌ترین tenant (Q-A2). |
| `WEB_ORIGIN` | مبدأ وب برای CORS/کوکی | باید `https://$DOMAIN` باشد. |
| `API_INTERNAL_URL` | آدرس api از داخل کانتینر web (SSR/rewrite) | در compose برای web تنظیم شده است: `http://api:4000`. |
| `NODE_ENV` / `TZ` / `LOG_LEVEL` | اجرا/زمان/لاگ | `production` / `UTC` / `info` (برای عیب‌یابی موقت `debug`). |
| `BACKUP_HOST_DIR` | مسیر میزبان برای بک‌آپ (profile backup) | پیش‌فرض `/var/backups/cement-bar`؛ باید وجود و مالکیت داشته باشد. |
| `BACKUP_RETENTION_DAYS` / `BACKUP_UPLOADS` | نگه‌داری و آرشیو uploads | پیش‌فرض ۱۴ روز و ۱. |

فایل کامل نمونه: `infra/docker/.env.prod.example` (فقط برای مرجع/اعتبارسنجی؛ مقادیر `CHANGEME` را deploy نکنید). توجه: چون `.gitignore` الگوی `.env.*` را می‌گیرد، این فایل تا وقتی استثنای `!infra/docker/.env.prod.example` به `.gitignore` اضافه نشود tracked نمی‌شود (بخش ۱۱.۳).

### ۲.۳ قواعد امنیتی فایل رازها

- `.env.prod` هرگز commit نمی‌شود (ریپو عمومی است). `.gitignore` الگوی `.env.*` را می‌گیرد.
- مود `600` و مالک `deploy`؛ `deploy.sh` مود بد را هشدار می‌دهد.
- یک کپی آفلاین **رمزنگاری‌شده** از `.env.prod` نگه دارید. بدون `FIELD_ENCRYPTION_KEY` بک‌آپ دیتابیس برای ستون‌های رمزنگاری‌شده بی‌فایده است.
- در CI، `gitleaks` اجرا می‌شود؛ اما قبل از هر push محلی هم `git diff --cached` را نگاه کنید.
- `docker compose config` رازها را در خروجی نشان می‌دهد؛ خروجی آن را در تیکت/چت عمومی نگذارید.

---

## ۳. TLS

گواهی در volume `cement-bar_letsencrypt` نگه‌داری می‌شود و nginx فقط وقتی فایل `live/<DOMAIN>/fullchain.pem` وجود داشته باشد قالب HTTPS را فعال می‌کند (`infra/nginx/nginx-start.sh`).

### ۳.۱ مسیر اصلی: Let's Encrypt با webroot

پیش‌شرط: DNS درست، پورت 80 باز، و سرور به Let's Encrypt دسترسی داشته باشد.

```bash
cd /opt/cement-bar
bash infra/scripts/deploy.sh --pull --tag v1.0.0-rc1 \
  --init-cert admin@bar.example.ir
```

این دستور ابتدا HTTP + ACME webroot را بالا می‌آورد، گواهی را با `certbot certonly --webroot` می‌گیرد، nginx را restart می‌کند و smoke test HTTPS را اجرا می‌کند. اگر شکست خورد:

```bash
docker compose -f infra/docker/compose.prod.yml --env-file infra/docker/.env.prod logs --tail=120 certbot
dig +short A bar.example.ir
curl -I http://bar.example.ir/.well-known/acme-challenge/test
```

در صورت اصلاح DNS/فایروال، همان دستور `--init-cert` را دوباره اجرا کنید. مراقب rate limit لتس‌انکریپت باشید (۵ شکست در ساعت) و بی‌دلیل تکرار نکنید.

**تمدید خودکار:** سرویس `certbot` در compose هر ۱۲ ساعت `certbot renew --webroot` را اجرا می‌کند و `nginx-start.sh` هر ۶ ساعت nginx را reload می‌کند تا گواهی تازه را بردارد.

```bash
dc logs --tail=100 certbot
dc exec -T certbot certbot renew --dry-run    # تست تمدید بدون نوشتن گواهی
```

اگر می‌خواهید تمدید را با cron میزبان انجام دهید، ابتدا سرویس certbot را متوقف کنید (`dc stop certbot`) تا دو renew هم‌زمان اجرا نشوند؛ سپس cron بسازید و مطمئن شوید nginx reload می‌شود.

### ۳.۲ مسیر جایگزین: گواهی تجاری (Q-C4)

اگر سرور ایران به Let's Encrypt دسترسی ندارد، گواهی معتبر تجاری (fullchain + private key، PEM، شامل دامنه) تهیه کنید و:

```bash
cd /opt/cement-bar
bash infra/scripts/install-cert.sh /path/to/fullchain.pem /path/to/privkey.pem
```

اسکریپت اعتبار زمانی، تطابق SAN با `DOMAIN` و تطابق کلید با گواهی را بررسی می‌کند، فایل‌ها را در volume در `live/<DOMAIN>/` می‌گذارد، مود 600 روی کلید می‌گذارد و nginx را restart می‌کند. `certbot renew` بعد از آن کاری برای تمدید ندارد (فقط ممکن است لاگ «no certificates» بدهد).

تمدید گواهی تجاری **دستی** است: ۳۰ روز قبل از انقضا فایل جدید بگیرید و همان اسکریپت را با فایل‌های جدید اجرا کنید. یک یادآور تقویمی بگذارید.

### ۳.۳ HSTS و تست

`infra/nginx/snippets/security-headers.conf` هدر زیر را روی HTTPS می‌فرستد:

```
Strict-Transport-Security: max-age=31536000; includeSubDomains
```

HSTS یک‌ساله است و مرورگر را به HTTPS قفل می‌کند؛ اگر گواهی خراب شود، سایت برای کاربران قبلی باز نمی‌شود تا گواهی درست شود. `preload` فعال نیست و بدون تصمیم مالک فعال نکنید. تست:

```bash
curl -sI https://bar.example.ir | grep -i strict-transport-security
echo | openssl s_client -connect bar.example.ir:443 -servername bar.example.ir 2>/dev/null \
  | openssl x509 -noout -subject -dates
```

بررسی انقضا (۳۰ روز):

```bash
echo | openssl s_client -connect bar.example.ir:443 -servername bar.example.ir 2>/dev/null \
  | openssl x509 -noout -checkend $((30*86400)) && echo "OK >30d"
```

---

## ۴. نصب اولیه

### ۴.۱ آوردن مخزن روی سرور

با دسترسی GitHub:

```bash
sudo -iu deploy
cd /opt/cement-bar
git clone https://github.com/Alisheikhalii/cement-bar.git .
git fetch --tags
git checkout v1.0.0-rc1
```

بدون دسترسی GitHub: از صفحه Release همان تگ، فایل «Source code (tar.gz)» را روی یک ماشین با اینترنت بگیرید، checksum را بررسی و با `scp` منتقل کنید (نام فایل بسته به GitHub ممکن است `<repo>-<tag>.tar.gz` باشد):

```bash
# روی ماشین با اینترنت
sha256sum /path/to/<source-archive>.tar.gz
scp /path/to/<source-archive>.tar.gz deploy@SERVER:/tmp/

# روی سرور
sha256sum /tmp/<source-archive>.tar.gz     # باید با مقدار بالا یکی باشد
mkdir -p /opt/cement-bar && tar -xzf /tmp/<source-archive>.tar.gz \
  -C /opt/cement-bar --strip-components=1
```

مخزن شامل `infra/nginx`، `infra/scripts` و `compose.prod.yml` است؛ بدون آن deploy معنا ندارد.

### ۴.۲ مسیر الف — کشیدن از GHCR

بسته‌های GHCR به‌طور پیش‌فرض private هستند. یکی را انتخاب کنید:

1. در GitHub → Packages، visibility بسته‌های `cement-bar-api` و `cement-bar-web` را Public کنید؛ یا
2. روی سرور با یک Personal Access Token با scope `read:packages` وارد شوید:

```bash
read -rsp "GHCR token: " GHCR_PAT; echo
printf '%s' "$GHCR_PAT" | docker login ghcr.io -u <github-username> --password-stdin
unset GHCR_PAT
```

سپس:

```bash
cd /opt/cement-bar
bash infra/scripts/deploy.sh --pull --tag v1.0.0-rc1
```

`--pull` همه تصاویر compose (شامل postgres/redis/nginx/certbot و تصاویر پایه backup) را می‌کشد. اگر Docker Hub از سرور در دسترس نیست، از مسیر ب استفاده کنید.

نام تصاویر: `ghcr.io/alisheikhalii/cement-bar-api:<TAG>` و `ghcr.io/alisheikhalii/cement-bar-web:<TAG>`. اگر `IMAGE_PREFIX` را عوض کردید، باید با مالک release یکی باشد.

### ۴.۳ مسیر ب — نصب آفلاین با tarball

`release.yml` روی هر تگ `v*` این فایل‌ها را به Release می‌چسباند:

| فایل | محتوا |
|---|---|
| `cement-bar-images-<TAG>.tar.gz` | ایمیج‌های api و web |
| `cement-bar-base-images-<TAG>.tar.gz` | postgres (alpine + bookworm)، redis، nginx، certbot |
| `images-<TAG>.txt` | فهرست دقیق تصاویر |
| `SHA256SUMS` | checksum همه فایل‌ها |

روی ماشین با اینترنت، assetها را دانلود و checksum را بررسی کنید؛ سپس به سرور منتقل کنید:

```bash
# در پوشه‌ای که assetها را دانلود کرده‌اید:
sha256sum -c SHA256SUMS
ssh deploy@SERVER 'mkdir -p /opt/cement-bar/dist'
scp cement-bar-images-v1.0.0-rc1.tar.gz \
    cement-bar-base-images-v1.0.0-rc1.tar.gz \
    images-v1.0.0-rc1.txt SHA256SUMS \
    deploy@SERVER:/opt/cement-bar/dist/
```

روی سرور دوباره بررسی و load کنید (اسکریپت خودش gzip را باز می‌کند):

```bash
cd /opt/cement-bar/dist && sha256sum -c SHA256SUMS && cd ..
bash infra/scripts/deploy.sh --tag v1.0.0-rc1 \
  --load dist/cement-bar-base-images-v1.0.0-rc1.tar.gz \
  --load dist/cement-bar-images-v1.0.0-rc1.tar.gz
```

محتوای هر دو tarball لازم است: base برای postgres/redis/nginx/certbot، app برای api/web. بعد از load:

```bash
dc images | grep -E 'cement-bar-(api|web)'
```

در سرور بدون اینترنت، `docker login` و `dc pull` را اجرا نکنید؛ همین مسیر کافی است.

### ۴.۴ ساخت tenant و اولین اپراتور کارخانه

بعد از اولین `deploy.sh` (که migrationها را اجرا می‌کند):

```bash
cd /opt/cement-bar
bash infra/scripts/bootstrap-admin.sh --username factory \
  --tenant "سیمان خاکستری نی‌ریز"
```

- رمز عبور را مخفی می‌پرسد؛ حداقل ۱۲ کاراکتر و قوی انتخاب کنید.
- اسکریپت داده مرجع استان/شهر (`reference-geo.sql`) را idempotent وارد می‌کند، سپس tenant و کاربر `FACTORY_OPERATOR` را می‌سازد و در صورت ساخت یا بازنشانی رمز، یک ردیف Audit ثبت می‌کند.
- خروجی `PUBLIC_TENANT_ID=<uuid>` را بردارید و در `.env.prod` بگذارید:

```bash
sed -i 's|^PUBLIC_TENANT_ID=.*|PUBLIC_TENANT_ID=<uuid-چاپ‌شده>|' infra/docker/.env.prod
bash infra/scripts/deploy.sh --tag v1.0.0-rc1
```

> **seed دمو را در prod اجرا نکنید.** `pnpm db:seed` باربری/راننده/رمزهای شناخته‌شده می‌سازد و برای دمو است. تنها مسیر مجاز prod همین `bootstrap-admin.sh` است. سپس باربری‌ها، سالن‌ها، مقاصد، بارگیرها، بسته‌بندی و محصولات را از پنل کارخانه بسازید.

### ۴.۵ Smoke test و ورود

```bash
curl -fsS https://bar.example.ir/api/healthz
curl -fsS https://bar.example.ir/api/readyz
curl -s -o /dev/null -w '%{http_code}\n' https://bar.example.ir/api/metrics   # باید 404
dc ps
dc logs --tail=80 api | grep -i 'migrat\|listening'
```

`healthz`/`readyz`: `healthz` فقط زنده بودن پروسه را می‌گوید؛ `readyz` اتصال DB و Redis را هم بررسی می‌کند و در خرابی 503 می‌دهد.

ورود: `https://bar.example.ir/login` با کاربر `factory` و رمزی که در bootstrap گذاشتید. اگر رمز را گم کردید، همان اسکریپت را با `--reset-password` اجرا کنید.

---

## ۵. Migration و seed

### ۵.۱ اجرای migration

در `compose.prod.yml` فقط سرویس `api` مقدار `RUN_MIGRATIONS=1` دارد. entrypoint (`infra/scripts/api-entrypoint.sh`) قبل از بالا آمدن برنامه `prisma migrate deploy` را اجرا می‌کند و worker با `RUN_MIGRATIONS=0` شروع می‌شود تا migration هم‌زمان اجرا نشود.

```bash
dc logs -f api | grep -i 'entrypoint\|migrat\|listening'
```

- اولین نصب ممکن است چند ثانیه تا چند دقیقه طول بکشد؛ healthcheck با `start_period=60s` و restart policy ادامه می‌دهد.
- اجرای دوباره migrationها idempotent است (`_prisma_migrations`).
- بررسی وضعیت:

```bash
dc exec -T postgres sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY finished_at DESC LIMIT 5;"'
```

### ۵.۲ سیاست seed در production

| کار | مجاز در prod؟ | توضیح |
|---|---|---|
| `bootstrap-admin.sh` | بله | tenant + اولین اپراتور کارخانه + استان/شهر مرجع، idempotent. |
| `pnpm db:seed` / `demo:day` | **نه** | داده دمو، باربری/راننده نمونه و رمزهای عمومی. |
| ساخت داده پایه (مقصد، بارگیر، بسته‌بندی، محصول، سالن) | از پنل کارخانه | با کاربر factory. |

`apps/api/prisma/seed/data.ts` منبع داده مرجع استان/شهر است و `reference-geo.sql` فقط همان ۳ استان/۴۱ شهر را دارد. اگر شهرهای دیگری لازم است، فعلاً API ساخت شهر وجود ندارد؛ این gap به ایجنت اصلی گزارش می‌شود و باید در `docs/DECISIONS.md` ثبت شود.

---

## ۶. به‌روزرسانی و rollback

### ۶.۱ به‌روزرسانی (بدون بازنویسی تاریخچه)

```bash
cd /opt/cement-bar

# 0) همیشه قبل از تغییر نسخه بک‌آپ بگیرید:
bash infra/scripts/backup.sh

# 1) کد/اسکریپت/nginx تگ جدید را بیاورید:
git fetch --tags
git checkout v1.0.0-rc1        # تگ جدید

# 2) تصاویر را بیاورید و بالا بیاورید:
bash infra/scripts/deploy.sh --tag v1.0.0-rc1 --pull
# یا در سرور آفلاین: --load dist/cement-bar-base-images-... --load dist/cement-bar-images-...

# 3) تگ را در .env.prod ماندگار کنید تا restart/reboot همان نسخه را بالا بیاورد:
sed -i 's|^TAG=.*|TAG=v1.0.0-rc1|' infra/docker/.env.prod
```

`docker compose up -d` کانتینرهای api/web را بازسازی می‌کند؛ چند ثانیه قطعی کوتاه طبیعی است (zero-downtime کامل نداریم). migrationها خودکار روی api اجرا می‌شوند. اگر release جدید migration دارد، اول بک‌آپ بگیرید.

اگر فقط ایمیج عوض شده و compose/nginx/scripts تغییری نکرده، checkout لازم نیست؛ ولی برای هم‌خوانی نسخه‌ها توصیه می‌شود.

### ۶.۲ Rollback با تگ قبلی

```bash
cd /opt/cement-bar
bash infra/scripts/backup.sh
bash infra/scripts/deploy.sh --tag v0.3.0 --pull    # یا --load tarballهای همان تگ
sed -i 's|^TAG=.*|TAG=v0.3.0|' infra/docker/.env.prod
```

**هشدار schema:** migrationها forward-only هستند. اگر نسخه جدید migration اضافه کرده باشد، کد قدیمی ممکن است با schema جدید کار کند یا نکند. برای rollback مطمئن:

1. بک‌آپ قبل از update داشته باشید.
2. اگر rollback کد کافی نبود، دیتابیس را با `restore.sh` به بک‌آپ قبل از update برگردانید (بخش ۷).
3. هرگز `git push --force`، `reset --hard` روی main یا حذف تاریخچه انجام ندهید. بازگشت با tag یا `git revert` است.

تصاویر تگ‌دار قدیمی را پاک نکنید:

```bash
docker image ls | grep cement-bar
# فقط لایه‌های بی‌استفاده را پاک کنید:
docker image prune          # dangling only
# از `docker system prune -a` استفاده نکنید؛ ایمیج‌های rollback را می‌برد.
```

---

## ۷. بک‌آپ و بازیابی

### ۷.۱ بک‌آپ

`infra/scripts/backup.sh` در دو حالت کار می‌کند:

- **host mode** (پیشنهادی): از cron روی میزبان، با `docker compose exec` و بدون نیاز به رمز روی argv.
- **container mode**: پروفایل `backup` در compose (`docker compose --profile backup up -d backup`).

یکی را انتخاب کنید؛ هر دو را هم‌زمان اجرا نکنید.

**cron روزانه (host mode):**

```bash
crontab -e
# 02:30 UTC هر روز (۰۶:۰۰ تهران):
30 2 * * * cd /opt/cement-bar && BACKUP_DIR=/var/backups/cement-bar BACKUP_RETENTION_DAYS=14 /usr/bin/env bash infra/scripts/backup.sh >> /var/log/cement-bar/backup.log 2>&1
```

```bash
sudo chown -R deploy:deploy /var/log/cement-bar
```

خروجی: `cement-bar-db-<UTC-stamp>.dump.gz` (pg_dump -Fc) و `cement-bar-uploads-<stamp>.tar.gz`. نگهداری پیش‌فرض ۱۴ روز است (`BACKUP_RETENTION_DAYS`). برای حذف uploads: `BACKUP_UPLOADS=0`.

**نسخه container:**

```bash
sudo mkdir -p /var/backups/cement-bar && sudo chown deploy:deploy /var/backups/cement-bar
dc --profile backup up -d backup
dc logs -f backup
```

**بررسی سلامت بک‌آپ:**

```bash
ls -lh /var/backups/cement-bar
gzip -t /var/backups/cement-bar/cement-bar-db-*.dump.gz
gzip -t /var/backups/cement-bar/cement-bar-uploads-*.tar.gz
```

**کپی خارج از سرور (offsite):** بک‌آپ شامل داده شخصی (کد ملی/شبا رمزنگاری‌شده در DB، فایل‌های روزانه) است. قبل از انتقال، رمزنگاری کنید:

```bash
# نمونه با age (کلید عمومی روی سرور، کلید خصوصی آفلاین)
age -r <age-public-key> -o /tmp/db.age /var/backups/cement-bar/cement-bar-db-<stamp>.dump.gz
rsync -av /tmp/db.age backup-host:/srv/cement-bar/
```

یا با rclone به یک bucket سازگار S3. حداقل روزی یک نسخه offsite و یک نسخه هفتگی دورتر نگه دارید. کپی رمزنگاری‌شده `.env.prod` را جدا و آفلاین نگه دارید.

### ۷.۲ بازیابی (تمرین و واقعی)

`restore.sh` دیتابیس را **جایگزین** می‌کند و در صورت `--uploads` کل uploads را هم عوض می‌کند. این عملیات مخرب است.

**تمرین روی محیط staging (توصیه اجباری):**

1. یک سرور/VM جدا با همان نسخه compose بالا بیاورید.
2. جدیدترین dump و uploads را کپی کنید.
3. `TAG` تصاویر staging را برابر تگ همان بک‌آپ بگذارید.
4. اجرا:

```bash
bash infra/scripts/restore.sh /path/cement-bar-db-<stamp>.dump.gz \
  --uploads /path/cement-bar-uploads-<stamp>.tar.gz
```

5. ورود با کاربر واقعی، بررسی چند گزارش و شمارش ردیف‌ها.

**روی production:**

```bash
cd /opt/cement-bar
bash infra/scripts/restore.sh /var/backups/cement-bar/cement-bar-db-<stamp>.dump.gz \
  --uploads /var/backups/cement-bar/cement-bar-uploads-<stamp>.tar.gz
# تأیید تعاملی: عبارت RESTORE را تایپ کنید. برای cron/DR: --yes
```

اسکریپت:

1. قبل از تغییر، یک safety backup می‌گیرد (مگر `--no-pre-backup`).
2. `nginx/web/worker/api` را stop می‌کند.
3. postgres را بالا می‌آورد و تا آماده شدن صبر می‌کند.
4. با `pg_restore --clean --if-exists --single-transaction --exit-on-error` بازیابی می‌کند.
5. uploads را بازنویسی می‌کند (اگر داده شده باشد).
6. کل استک را بالا می‌آورد؛ api migrationهای pending را اجرا می‌کند.

بعد از restore، همان تگ ایمیجی را بالا بیاورید که با schema بک‌آپ سازگار است. اگر بک‌آپ از نسخه قدیمی‌تر است و migration جدید لازم دارد، api آن را forward اجرا می‌کند؛ اگر بک‌آپ از نسخه جدیدتر از کد است، api ممکن است بالا نیاید — در این حالت تگ جدیدتر را deploy کنید یا بک‌آپ سازگار برگزینید.

**RPO/RTO پیشنهادی:** RPO روزانه (بک‌آپ ۲:۳۰ UTC)، RTO تمرین‌شده کمتر از ۳۰ دقیقه روی سرور مشابه.

---

## ۸. مانیتورینگ و عملیات

### ۸.۰ اتصال دیتابیس و خطای «شلوغی» (503)

`DATABASE_URL` باید `connection_limit` و `pool_timeout` داشته باشد:

```text
postgresql://...?schema=public&connection_limit=10&pool_timeout=20
```

- یک نمونهٔ `api` و یک `worker` هر کدام pool مستقل دارند؛ مجموع باید کمتر از
  `max_connections` پستگرس (پیش‌فرض ۱۰۰) باشد. روی سرور ۲ گیگ، ۱۰ کافی است.
- وقتی pool پر باشد، Prisma خطای `P2024` («Unable to start a transaction in the given time») یا
  `P2028` می‌دهد. از rc2 این خطاها به **503 + هدر `Retry-After: 2`** ترجمه می‌شوند (نه 500)، چون
  گذرا هستند و کلاینت می‌تواند دوباره تلاش کند.
- اگر 503 زیاد دیدید: `docker stats` و لاگ api را ببینید؛ اگر pool مقصر بود `connection_limit` را
  کمی بالا ببرید و بعد از upgrading RAM دوباره سنجید.

### ۸.۱ سلامت و متریک

| مسیر | دسترسی | معنا |
|---|---|---|
| `GET /api/healthz` | عمومی | پروسه api زنده است (بدون DB/Redis). |
| `GET /api/readyz` | عمومی | DB و Redis سالم‌اند؛ در خرابی 503. |
| `GET /api/metrics` | فقط شبکه داخلی | Prometheus metrics. |

nginx صراحتاً `/api/metrics` را 404 می‌کند و خود API هم فقط از IP خصوصی می‌پذیرد. بررسی:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://bar.example.ir/api/metrics   # 404
dc exec -T api node -e "fetch('http://127.0.0.1:4000/api/metrics').then(async r=>{console.log(r.status);console.log((await r.text()).slice(0,200))})"
```

برای scrape واقعی، Prometheus را به شبکه داخلی compose وصل کنید (پورت را فقط روی loopback منتشر کنید). فایل `prometheus.yml` را خودتان با target `api:4000` بسازید:

```bash
docker network ls | grep cement-bar_internal
docker run -d --name cb-prometheus --restart unless-stopped \
  --network cement-bar_internal -p 127.0.0.1:9090:9090 \
  -v /opt/cement-bar/monitoring/prometheus.yml:/etc/prometheus/prometheus.yml:ro \
  prom/prometheus
# scrape target: http://api:4000/api/metrics
```

### ۸.۲ پایش روزمره

```bash
dc ps
dc logs --tail=100 api
dc logs -f worker
docker stats --no-stream
df -h /
docker system df
```

- **restart policy** همه سرویس‌ها `unless-stopped` است؛ بعد از reboot میزبان، Docker استک را بالا می‌آورد.
- **لاگ‌ها** با `json-file` و سقف 10MB × 5 فایل چرخش می‌کنند.
- **هشدارهای پیشنهادی:** readyz غیر 200 برای ۲ دقیقه، دیسک > ۸۰٪، سن بک‌آپ > ۲۶ ساعت، نرخ 5xx، انقضای گواهی < ۲۱ روز.
- **مونیتور خارجی:** یک سرویس uptime روی `https://bar.example.ir/api/readyz` بگذارید (نه فقط healthz).
- **گواهی:** `dc exec -T certbot certbot certificates` یا `openssl` (بخش ۳.۳).

### ۸.۳ worker و Q-C2

worker فعلی هیچ endpoint سلامت HTTP ندارد و healthcheck آن عمداً غیرفعال است. همچنین در v1 پردازنده BullMQ ثبت نکرده و scheduler پنجره‌ها در api هم اجرا می‌شود (idempotent). بنابراین:

- خرابی worker باعث از کار افتادن صف نمی‌شود، ولی اگر گیر کند تشخیص خودکار ندارد.
- پایش: `dc logs --tail=100 worker` و `docker stats worker`.
- ریستارت دستی: `dc restart worker`.
- در آینده با اضافه شدن jobهای واقعی BullMQ، یک `/healthz` سبک یا heartbeat برای worker لازم است (Q-C2 باز است).

---

## ۹. عیب‌یابی

| نشانه | علت‌های محتمل | اقدام |
|---|---|---|
| `postgres` unhealthy / api بالا نمی‌آید | رمز اشتباه در `DATABASE_URL`، دیسک پر، volume خراب، `pgdata` پاک‌شده | `dc logs postgres`؛ `dc exec postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`؛ تطابق `POSTGRES_PASSWORD` و `DATABASE_URL`؛ `df -h`. هرگز `pgdata` را بدون بک‌آپ حذف نکنید. |
| `redis` unhealthy یا خطای write | `REDIS_PASSWORD` ناهماهنگ، AOF خراب، پر شدن `maxmemory` با `noeviction` | `dc logs redis`؛ `dc exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping'`؛ `dc exec redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli INFO memory'`؛ در صورت نیاز `maxmemory` را در compose بالا ببرید. |
| 502 Bad Gateway | api/web unhealthy یا crash، nginx زودتر از upstream بالا آمده | `dc ps`؛ `dc logs --tail=120 api`؛ `dc logs --tail=120 web`؛ `dc exec nginx wget -qO- http://api:4000/api/healthz`؛ `dc restart api web nginx`. |
| 504 / قطع SSE | timeout پروکسی، مرورگر پشت پروکسی، buffering | SSE در nginx تنظیم شده؛ `dc logs nginx`؛ برای درخواست طولانی `proxy_read_timeout` را در `https.conf.template` بررسی کنید. |
| تمدید گواهی شکست | DNS عوض شده، پورت 80 بسته، Let's Encrypt در دسترس نیست، rate limit | `dc logs --tail=120 certbot`؛ `dig +short A DOMAIN`؛ `curl -I http://DOMAIN/.well-known/acme-challenge/`؛ در صورت مسدود بودن LE به بخش ۳.۲ بروید. |
| 429 هنگام باز شدن سالن (Q-C1) | محدودیت per-IP nginx؛ رانندگان پشت CGNAT IP مشترک دارند | `dc logs nginx \| grep limiting`؛ سقف `general`/`login` در `infra/nginx/nginx.conf` را با احتیاط و بعد از بنچمارک بالا ببرید؛ محدودیت per-user در Nest باید بماند. `dc restart nginx`. |
| دیسک پر | لاگ‌های docker، تصاویر قدیمی، بک‌آپ‌ها، WAL | `df -h`؛ `docker system df`؛ `docker image prune` (فقط dangling)؛ چرخش/پاک‌سازی بک‌آپ؛ `pg_dump`/WAL را دستی حذف نکنید. |
| زمان/پنجره اشتباه | timezone میزبان/DB/BUSINESS_TIMEZONE، ساعت بدون sync | `timedatectl`؛ `dc exec postgres date -u`؛ `dc exec api date -u`؛ `dc exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT now(); SHOW TimeZone;"'`؛ `BUSINESS_TIMEZONE=Asia/Tehran` را بررسی کنید. |
| migration شکست خورد | migration ناسازگار، DB قفل/پر، تگ اشتباه | `dc logs api`؛ بک‌آپ بگیرید؛ `_prisma_migrations` را ببینید؛ بدون تأیید مالک `migrate resolve` نزنید. |
| آپلود فایل روزانه 413 | بدنه بزرگ‌تر از `client_max_body_size` یا سقف ۱۰MiB برنامه | nginx روی ۱۲m تنظیم شده؛ فایل ورودی باید ≤ ۱۰MiB باشد؛ `dc logs nginx`. |
| ورود ناموفق/کوکی نمی‌ماند | `COOKIE_SECURE=false` روی HTTP، `WEB_ORIGIN` نادرست، قفل ۵ تلاش، رمز اشتباه | HTTPS را چک کنید؛ `WEB_ORIGIN=https://DOMAIN`؛ بعد از ۵ تلاش ناموفق ۱۵ دقیقه صبر یا با `bootstrap-admin.sh --reset-password` رمز را عوض کنید. |
| `permission denied` برای docker | کاربر در گروه docker نیست یا session قدیمی است | `id`؛ `sudo usermod -aG docker deploy`؛ logout/login مجدد. |
| پورت 80/443 اشغال است | nginx میزبان/سرویس دیگر | `sudo ss -lntp \| grep -E ':(80|443)'`؛ سرویس مزاحم را متوقف کنید. |
| OOM / kill شدن api | سقف حافظه کم، رشد حافظه | `docker stats`؛ `dmesg -T \| tail`؛ سقف memory در compose را با توجه به RAM سرور تنظیم کنید. |
| GHCR 401/403 | بسته private و بدون login، توکن بدون `read:packages` | `docker login ghcr.io`؛ یا بسته را Public کنید؛ یا مسیر آفلاین (بخش ۴.۳). |
| worker بی‌صدا | healthcheck ندارد (Q-C2) | `dc logs worker`؛ `dc restart worker`؛ مصرف CPU/حافظه را ببینید. |

---

## ۱۰. چک‌لیست سخت‌سازی امنیتی

- [ ] کاربر `deploy` غیر root است؛ SSH با کلید و بدون رمز/root login (`/etc/ssh/sshd_config`).
- [ ] UFW فقط 22/80/443 را باز می‌کند؛ پورت‌های DB/Redis/API/Web منتشر نشده‌اند.
- [ ] `.env.prod` مود 600، مالک deploy و خارج از git است؛ کپی آفلاین رمزنگاری‌شده دارد.
- [ ] `FIELD_ENCRYPTION_KEY` و `FIELD_HASH_KEY` در جای امن و آفلاین نگه‌داری می‌شوند (گم شدن = داده غیرقابل بازیابی).
- [ ] `COOKIE_SECURE=true` و TLS فعال؛ HSTS بررسی شده است.
- [ ] `PUBLIC_TENANT_ID` تنظیم شده و با tenant واقعی یکی است (Q-A2).
- [ ] `seed` دمو در prod اجرا نشده؛ رمزها پیش‌فرض/شناخته‌شده نیستند.
- [ ] بسته‌های GHCR private‌اند یا توکن `read:packages` حداقلی است؛ توکن در shell history نیست.
- [ ] کانتینرها با `read_only`, `cap_drop: ALL`, `no-new-privileges` و کاربر non-root اجرا می‌شوند (در compose تنظیم شده).
- [ ] `/api/metrics` از بیرون 404 است و فقط از شبکه داخلی scrape می‌شود.
- [ ] لاگ‌ها چرخش دارند و PII در لاگ‌ها نیست (برنامه ماسک می‌کند؛ لاگ nginx شامل URL است).
- [ ] بک‌آپ‌ها رمزنگاری‌شده offsite می‌روند و بازیابی تمرین شده است.
- [ ] Docker، Ubuntu و ایمیج‌ها به‌روز نگه داشته می‌شوند؛ `unattended-upgrades` فعال است.
- [ ] ایمیج‌های rollback نگه داشته می‌شوند؛ `docker system prune -a` اجرا نمی‌شود.

---

## ۱۱. چه چیزی تست شده و چه چیزی نه (صادقانه)

### ۱۱.۱ بررسی‌های ایستا (انجام‌شده در همین تغییر)

| مورد | روش | نتیجه |
|---|---|---|
| سینتکس همه اسکریپت‌ها | `bash -n infra/scripts/*.sh infra/nginx/nginx-start.sh` | سبز |
| سینتکس YAML | parse با Python YAML | `compose.prod.yml` و `release.yml` معتبر |
| `gen-secrets.sh` | بررسی دستی آرگومان‌ها، `--out` و متغیرهای تولیدی | static |
| `deploy.sh` / `restore.sh` / `bootstrap-admin.sh` / `install-cert.sh` | خواندن کامل مسیر آرگومان‌ها و مسیرها؛ cross-check با compose و اسکریپت‌ها | static |
| تطابق env | همه متغیرهای interpolation در `.env.prod.example` و `gen-secrets.sh` با compose | بررسی شد |
| release workflow | dummy env با compose هم‌خوان است؛ فهرست ایمیج‌های base/app بررسی می‌شود | static |
| nginx | بررسی مسیر SSE `/api/events`، مسدودسازی `/api/metrics`، اندازه بدنه 12m | static |

### ۱۱.۲ تست نشده / نیازمند VM واقعی

- `docker compose config` کامل، build ایمیج‌ها، `docker load`، بالا آمدن استک، healthcheckها و restart policy.
- صدور/تمدید واقعی گواهی Let's Encrypt و fallback گواهی تجاری.
- `prisma migrate deploy` روی DB تازه، `bootstrap-admin.sh` و ورود واقعی اپراتور.
- `backup.sh` و `restore.sh` (شامل uploads) و تمرین DR.
- `release.yml` روی GitHub Actions (push tag).
- رفتار 429 در بار واقعی (Q-C1) و Q-C2 (worker).
- نصب روی سرور ایران با شبکه محدود (GHCR/Docker Hub/Let's Encrypt).

هیچ‌کدام از این موارد در این تغییر روی سرور اجرا نشده‌اند؛ وضعیت «تست‌شده» فقط برای موارد ایستای جدول بالاست.

### ۱۱.۳ اجراهای انجام‌شده توسط ایجنت اصلی (افزوده در بازبینی P4)

| مورد | دستور | نتیجه |
|---|---|---|
| سینتکس اسکریپت‌های شل | `bash -n infra/scripts/*.sh infra/nginx/nginx-start.sh` | سبز |
| سینتکس `bootstrap-admin.js` | `node --check` | سبز |
| اعتبارسنجی compose تولیدی | `docker compose -f infra/docker/compose.prod.yml --env-file <temp .env.prod> config --quiet` و `--profile backup config --services` | سبز؛ سرویس‌ها: `api, backup, certbot, nginx, postgres, redis, web, worker` |
| بازبینی env | کپی موقت از `.env.prod.example` ساخته و بعد از اعتبارسنجی حذف شد (فایل واقعی لمس نشد) | سبز |

> **توجه:** `docker compose config` فقط معتبر بودن ساختار/متغیرها را ثابت می‌کند؛ **build و up و
> migrate و بک‌آپ/بازیابی** هنوز روی VM اجرا نشده‌اند (بخش ۱۱.۲).

### ۱۱.۴ دستورهای اعتبارسنجی برای ایجنت اصلی (با Docker)

```bash
cd "h:/vibe coding/cement bar"

# compose به env_file ثابت infra/docker/.env.prod نیاز دارد؛ برای اعتبارسنجی
# یک کپی موقت از نمونه بسازید. اگر فایل واقعی وجود دارد، دست نزنید.
if [ -e infra/docker/.env.prod ]; then
  echo "infra/docker/.env.prod exists; skipping validation (do not overwrite real secrets)" >&2
else
  cp infra/docker/.env.prod.example infra/docker/.env.prod

  # 1) compose با env نمونه:
  docker compose -f infra/docker/compose.prod.yml \
    --env-file infra/docker/.env.prod config --quiet

  # 2) فهرست تصاویر (باید api/web + پایه‌ها را بدهد):
  docker compose -f infra/docker/compose.prod.yml \
    --env-file infra/docker/.env.prod --profile backup config --images

  # 3) بررسی interpolation کلیدی:
  docker compose -f infra/docker/compose.prod.yml \
    --env-file infra/docker/.env.prod --profile backup config \
    | grep -E 'API_INTERNAL_URL|BACKUP_RETENTION_DAYS|BACKUP_UPLOADS|healthcheck'

  # 4) پاک‌سازی فایل موقت اعتبارسنجی:
  rm -f infra/docker/.env.prod
fi

# 5) اگر shellcheck نصب است:
shellcheck infra/scripts/*.sh infra/nginx/nginx-start.sh
```

> برای اجرای واقعی استک، `.env.prod` باید با `gen-secrets.sh` ساخته شود؛ نمونه با `CHANGEME` برای بالا آمدن برنامه معتبر نیست (zod کلیدهای کوتاه را رد می‌کند). build/up واقعی را روی VM یا Docker Desktop با env تولیدشده انجام دهید.

> `.env.prod.example` در `.gitignore` با الگوی `.env.*` گرفته می‌شود. برای commit شدن آن، ایجنت اصلی باید یک خط استثنا اضافه کند:
> `!infra/docker/.env.prod.example`. (خارج از محدوده این تغییر است.)

---

## ۱۲. پیوست: مسیرها، پورت‌ها و volumeها

| مورد | مقدار |
|---|---|
| پروژه compose | `cement-bar` |
| شبکه داخلی | `cement-bar_internal` (بدون اینترنت، بدون پورت منتشرشده) |
| شبکه edge | `cement-bar_edge` (nginx/certbot) |
| پورت‌های عمومی | 80، 443 (nginx) |
| پورت‌های داخلی | api 4000، web 3000، postgres 5432، redis 6379 |
| volumeها | `cement-bar_pgdata`، `cement-bar_redisdata`، `cement-bar_uploads`، `cement-bar_certbot-www`، `cement-bar_letsencrypt` |
| فایل env | `infra/docker/.env.prod` (600) |
| compose | `infra/docker/compose.prod.yml` |
| nginx | `infra/nginx/nginx.conf`، `templates/`، `snippets/` |
| اسکریپت‌ها | `infra/scripts/{deploy,backup,restore,gen-secrets,bootstrap-admin,install-cert,api-entrypoint}.sh`، `bootstrap-admin.js`، `reference-geo.sql` |
| release | `.github/workflows/release.yml` |
| بک‌آپ پیش‌فرض | `/var/backups/cement-bar` |
| لاگ بک‌آپ | `/var/log/cement-bar/backup.log` |
