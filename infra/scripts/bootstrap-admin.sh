#!/usr/bin/env bash
# First-install production bootstrap: tenant + first factory operator (+ static geography).
#
# Usage:
#   infra/scripts/bootstrap-admin.sh [--username factory] [--tenant "سیمان ..."]
#                                    [--display-name "اپراتور کارخانه"]
#                                    [--reset-password] [--skip-reference-data]
#
# Run it AFTER the stack has started once (so `prisma migrate deploy` has created the
# tables). It starts postgres if needed, inserts the static province/city reference
# data (idempotent), then creates the tenant and FACTORY_OPERATOR using the api image.
# The password is prompted (hidden) and is never passed on the command line.
#
# For automation set ADMIN_PASSWORD in the environment (min 12 chars).
# The last stdout line is `PUBLIC_TENANT_ID=<uuid>`; put it in infra/docker/.env.prod.
#
# Do NOT run the demo seed (`pnpm db:seed`) in production: it creates demo carriers,
# drivers and well-known passwords. See docs/RUNBOOK.md §5.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_DIR="$(cd "$SCRIPT_DIR/../docker" && pwd)"
COMPOSE_FILE="$COMPOSE_DIR/compose.prod.yml"
ENV_FILE="${ENV_FILE:-$COMPOSE_DIR/.env.prod}"

USERNAME="factory"
TENANT_NAME="سیمان خاکستری نی‌ریز"
DISPLAY_NAME="اپراتور کارخانه"
RESET=0
WITH_REFERENCE=1

log() { printf '[bootstrap] %s\n' "$*"; }
warn() { printf '[bootstrap] WARNING: %s\n' "$*" >&2; }
die() { printf '[bootstrap] ERROR: %s\n' "$*" >&2; exit 1; }

usage() { sed -n '2,18p' "$0"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --username) USERNAME="${2:?--username needs a value}"; shift 2 ;;
    --tenant) TENANT_NAME="${2:?--tenant needs a value}"; shift 2 ;;
    --display-name) DISPLAY_NAME="${2:?--display-name needs a value}"; shift 2 ;;
    --reset-password) RESET=1; shift ;;
    --skip-reference-data) WITH_REFERENCE=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

command -v docker >/dev/null || die "docker not installed"
docker compose version >/dev/null 2>&1 || die "docker compose v2 plugin required"
[[ -f "$ENV_FILE" ]] || die "env file not found: $ENV_FILE (run infra/scripts/gen-secrets.sh first)"
[[ -f "$SCRIPT_DIR/bootstrap-admin.js" ]] || die "missing $SCRIPT_DIR/bootstrap-admin.js"

dc() { docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }

log "validating compose configuration"
dc config --quiet

api_image="$(dc config --images | grep -E 'cement-bar-api:' | head -n1 || true)"
[[ -n "$api_image" ]] || die "could not resolve the api image from compose (check TAG/IMAGE_PREFIX)"
docker image inspect "$api_image" >/dev/null 2>&1 \
  || die "api image not present locally: $api_image (run deploy.sh --load/--pull first)"
log "using api image: $api_image"

log "starting postgres"
dc up -d postgres >/dev/null

deadline=$((SECONDS + 90))
until dc exec -T postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1; do
  (( SECONDS < deadline )) || die "postgres did not become ready in 90s (see: dc logs postgres)"
  sleep 2
done
log "postgres ready"

if [[ "$WITH_REFERENCE" == "1" ]]; then
  log "inserting static province/city reference data"
  dc exec -T postgres sh -c \
    'exec psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f -' \
    < "$SCRIPT_DIR/reference-geo.sql" \
    || die "reference data failed; has the stack run migrations at least once? (deploy.sh)"
fi

if [[ -n "${ADMIN_PASSWORD:-}" ]]; then
  password="$ADMIN_PASSWORD"
else
  [[ -t 0 ]] || die "stdin is not a TTY; set ADMIN_PASSWORD (>=12 chars) for automation"
  read -rsp "Password for factory operator \"$USERNAME\": " password; echo
  read -rsp "Repeat password: " password2; echo
  [[ "$password" == "$password2" ]] || die "passwords do not match"
fi
[[ ${#password} -ge 12 ]] || die "password must be at least 12 characters"
[[ "$password" != "$USERNAME" ]] || die "password must not equal the username"

# -e ADMIN_PASSWORD (no value) passes the exported value without putting it in argv.
export ADMIN_PASSWORD="$password"
trap 'unset ADMIN_PASSWORD' EXIT
export ADMIN_USERNAME="$USERNAME"
export ADMIN_DISPLAY_NAME="$DISPLAY_NAME"
export TENANT_NAME
export RESET_PASSWORD="$RESET"
unset password password2

log "creating/updating tenant and operator"
dc run --rm --no-deps -T \
  -e ADMIN_USERNAME \
  -e ADMIN_PASSWORD \
  -e ADMIN_DISPLAY_NAME \
  -e TENANT_NAME \
  -e RESET_PASSWORD \
  --entrypoint node api - < "$SCRIPT_DIR/bootstrap-admin.js"

unset ADMIN_PASSWORD
log "next: set PUBLIC_TENANT_ID in $ENV_FILE, then re-run deploy.sh or:"
log "      docker compose -f $COMPOSE_FILE --env-file $ENV_FILE up -d --force-recreate api worker"
