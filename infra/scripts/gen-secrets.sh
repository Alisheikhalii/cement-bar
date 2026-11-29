#!/usr/bin/env bash
# Generate a production env file with strong random secrets.
#
#   infra/scripts/gen-secrets.sh --domain bar.example.ir --tag v1.0.0-rc1 \
#     --out infra/docker/.env.prod
#   chmod 600 infra/docker/.env.prod       # --out already writes mode 600
#
# Without --out the file is printed to stdout (redirect it yourself and chmod):
#   infra/scripts/gen-secrets.sh --domain bar.example.ir --tag v1.0.0-rc1 > infra/docker/.env.prod
#
# NEVER commit the output (the repository is public). Keep an offline copy:
# losing FIELD_ENCRYPTION_KEY makes encrypted national ids / IBANs unrecoverable,
# and losing FIELD_HASH_KEY breaks searchable hashes of existing records.
set -euo pipefail

DOMAIN="example.invalid"
TAG="latest"
OUT=""
FORCE=0

usage() {
  sed -n '2,13p' "$0"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2:?--domain needs a value}"; shift 2 ;;
    --tag) TAG="${2:?--tag needs a value}"; shift 2 ;;
    --out) OUT="${2:?--out needs a file}"; shift 2 ;;
    --force) FORCE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

command -v openssl >/dev/null || { echo "openssl is required" >&2; exit 1; }

# Keep values safe for docker compose env-file interpolation and for URLs.
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ && "$DOMAIN" == *.* ]] \
  || { echo "invalid --domain: $DOMAIN" >&2; exit 1; }
[[ "$TAG" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] \
  || { echo "invalid --tag: $TAG" >&2; exit 1; }

b64() { openssl rand -base64 "$1" | tr -d '\n'; }
hex() { openssl rand -hex "$1"; }

PG_USER=cb
PG_DB=cement_bar
PG_PASS="$(hex 24)"
REDIS_PASS="$(hex 24)"

# Hex passwords are URL-safe (DATABASE_URL / REDIS_URL) and shell-safe in env files.
content="$(cat <<EOF
# cement-bar production env — generated $(date -u +%FT%TZ). DO NOT COMMIT.
# Keep an offline encrypted copy: FIELD_ENCRYPTION_KEY / FIELD_HASH_KEY are irreplaceable.
# --- compose interpolation ---
TAG=${TAG}
DOMAIN=${DOMAIN}
POSTGRES_USER=${PG_USER}
POSTGRES_PASSWORD=${PG_PASS}
POSTGRES_DB=${PG_DB}
REDIS_PASSWORD=${REDIS_PASS}
# IMAGE_PREFIX=ghcr.io/alisheikhalii
# BACKUP_HOST_DIR=/var/backups/cement-bar
# BACKUP_RETENTION_DAYS=14
# BACKUP_UPLOADS=1

# --- application ---
NODE_ENV=production
TZ=UTC
DATABASE_URL=postgresql://${PG_USER}:${PG_PASS}@postgres:5432/${PG_DB}?schema=public
REDIS_URL=redis://:${REDIS_PASS}@redis:6379
API_PORT=4000
WEB_PORT=3000
API_INTERNAL_URL=http://api:4000
WEB_ORIGIN=https://${DOMAIN}
JWT_ACCESS_SECRET=$(b64 48)
JWT_REFRESH_SECRET=$(b64 48)
FIELD_ENCRYPTION_KEY=$(b64 32)
FIELD_HASH_KEY=$(b64 32)
COOKIE_SECURE=true
UPLOAD_DIR=/app/uploads
BUSINESS_TIMEZONE=Asia/Tehran
LOG_LEVEL=info
# UUID printed by infra/scripts/bootstrap-admin.sh. Set it on first install,
# then recreate api+worker. Empty = oldest tenant (not recommended in production).
PUBLIC_TENANT_ID=
EOF
)"

if [[ -n "$OUT" ]]; then
  if [[ -e "$OUT" && "$FORCE" != "1" ]]; then
    echo "refusing to overwrite existing file: $OUT (use --force)" >&2
    exit 1
  fi
  out_dir="$(dirname "$OUT")"
  mkdir -p "$out_dir"
  tmp="$(mktemp "$out_dir/.env.prod.XXXXXX")"
  trap 'rm -f "$tmp"' EXIT
  (umask 077 && printf '%s\n' "$content" > "$tmp")
  chmod 600 "$tmp"
  mv -f "$tmp" "$OUT"
  trap - EXIT
  echo "wrote $OUT (mode 600)" >&2
  echo "next: edit PUBLIC_TENANT_ID after bootstrap-admin.sh (file mode is already 600)" >&2
else
  printf '%s\n' "$content"
  echo "note: redirect to infra/docker/.env.prod and run: chmod 600 infra/docker/.env.prod" >&2
fi
