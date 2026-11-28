#!/usr/bin/env bash
# Install a commercial / externally issued TLS certificate (DECISIONS Q-C4 fallback).
#
# Usage:
#   infra/scripts/install-cert.sh <fullchain.pem> <privkey.pem>
#
# The files are copied into the compose `letsencrypt` volume at
# /etc/letsencrypt/live/<DOMAIN>/ (what the nginx template reads), then nginx is
# restarted. The certificate must be valid for DOMAIN and the private key must match.
# Renewal is manual with this script; `certbot renew` has nothing to renew.
#
# Use deploy.sh --init-cert EMAIL instead when Let's Encrypt is reachable.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_DIR="$(cd "$SCRIPT_DIR/../docker" && pwd)"
COMPOSE_FILE="$COMPOSE_DIR/compose.prod.yml"
ENV_FILE="${ENV_FILE:-$COMPOSE_DIR/.env.prod}"

log() { printf '[cert] %s\n' "$*"; }
die() { printf '[cert] ERROR: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,12p' "$0"; }

FULLCHAIN="${1:-}"
PRIVKEY="${2:-}"
[[ $# -eq 2 && -n "$FULLCHAIN" && -n "$PRIVKEY" ]] || { usage; exit 1; }

command -v docker >/dev/null || die "docker not installed"
command -v openssl >/dev/null || die "openssl is required on the host"
[[ -f "$FULLCHAIN" ]] || die "not found: $FULLCHAIN"
[[ -f "$PRIVKEY" ]] || die "not found: $PRIVKEY"
[[ -f "$ENV_FILE" ]] || die "env file not found: $ENV_FILE"

env_get() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' ; }
DOMAIN="$(env_get DOMAIN)"
[[ -n "$DOMAIN" ]] || die "DOMAIN not set in $ENV_FILE"

openssl x509 -in "$FULLCHAIN" -noout >/dev/null 2>&1 || die "not a PEM certificate: $FULLCHAIN"
openssl pkey -in "$PRIVKEY" -noout >/dev/null 2>&1 || die "not an unencrypted PEM private key: $PRIVKEY"
openssl x509 -in "$FULLCHAIN" -noout -checkend 0 >/dev/null \
  || die "certificate is already expired"
openssl x509 -in "$FULLCHAIN" -noout -checkhost "$DOMAIN" 2>&1 | grep -q 'does match' \
  || die "certificate does not cover $DOMAIN (SAN/CN check failed)"

if ! cmp -s \
  <(openssl x509 -in "$FULLCHAIN" -noout -pubkey) \
  <(openssl pkey -in "$PRIVKEY" -pubout); then
  die "private key does not match the certificate"
fi

CERT_DIR="$(cd "$(dirname "$FULLCHAIN")" && pwd)"
FULL_NAME="$(basename "$FULLCHAIN")"
KEY_NAME="$(basename "$PRIVKEY")"

dc() { docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }
dc config --quiet

certbot_image="$(dc config --images | grep -E 'certbot/certbot:' | head -n1 || true)"
[[ -n "$certbot_image" ]] || die "certbot image not found in compose"
docker image inspect "$certbot_image" >/dev/null 2>&1 \
  || die "certbot image not present locally: $certbot_image (run deploy.sh --load/--pull first)"

log "copying certificate for $DOMAIN into the letsencrypt volume"
dc run --rm --no-deps -T \
  -v "$CERT_DIR:/certs:ro" \
  -e DOMAIN="$DOMAIN" \
  -e SRC_FULL="/certs/$FULL_NAME" \
  -e SRC_KEY="/certs/$KEY_NAME" \
  --entrypoint sh certbot -c '
    set -eu
    dst="/etc/letsencrypt/live/$DOMAIN"
    mkdir -p "$dst"
    cp "$SRC_FULL" "$dst/fullchain.pem"
    cp "$SRC_KEY" "$dst/privkey.pem"
    chmod 644 "$dst/fullchain.pem"
    chmod 600 "$dst/privkey.pem"
    echo "[cert] installed $dst/fullchain.pem"
  '

[[ -n "$(dc ps -q nginx 2>/dev/null | head -n1)" ]] \
  || die "nginx is not running; start the stack with deploy.sh and re-run this script"

log "restarting nginx"
dc restart nginx >/dev/null
log "verify: curl -I https://$DOMAIN  (or: bash infra/scripts/deploy.sh --tag <TAG> --no-smoke)"
log "renewal is manual: run this script again with the new files before expiry"
