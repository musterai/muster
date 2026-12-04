#!/usr/bin/env sh
# Creates secrets/ for compose.yml: random passwords and the OIDC client
# secret, the Keycloak realm with Muster's client, and a dns.env template.
# Run it once on the host, after filling in .env. It never overwrites a file,
# and it prints no secret values.
set -eu
cd "$(dirname "$0")"

[ -f .env ] || { echo "Copy .env.example to .env and fill it in first." >&2; exit 1; }
# shellcheck disable=SC1091
. ./.env
: "${MUSTER_HOST:?Set MUSTER_HOST in .env}"

umask 077
mkdir -p secrets
chmod 700 secrets

random() { openssl rand -hex 24; }
create() { # create FILE: writes stdin to FILE unless it exists
  if [ -e "secrets/$1" ]; then echo "keep    secrets/$1"; cat >/dev/null; return; fi
  cat >"secrets/$1"
  # Readable inside the unprivileged containers; the directory stays 0700.
  chmod 644 "secrets/$1"
  echo "created secrets/$1"
}

[ -e secrets/oidc_client_secret ] || random | tr -d '\n' | create oidc_client_secret
[ -e secrets/keycloak_db_password ] || random | tr -d '\n' | create keycloak_db_password

if [ ! -e secrets/keycloak.env ]; then
  {
    echo "KC_DB_PASSWORD=$(cat secrets/keycloak_db_password)"
    echo "KC_BOOTSTRAP_ADMIN_USERNAME=admin"
    echo "KC_BOOTSTRAP_ADMIN_PASSWORD=$(random)"
  } | create keycloak.env
  chmod 600 secrets/keycloak.env
fi

if [ ! -e secrets/realm.json ]; then
  cat <<JSON | create realm.json
{
  "realm": "muster",
  "enabled": true,
  "sslRequired": "external",
  "registrationAllowed": false,
  "loginWithEmailAllowed": true,
  "clients": [{
    "clientId": "muster",
    "secret": "$(cat secrets/oidc_client_secret)",
    "publicClient": false,
    "standardFlowEnabled": true,
    "directAccessGrantsEnabled": false,
    "redirectUris": ["https://${MUSTER_HOST}/api/v1/auth/callback"],
    "webOrigins": ["https://${MUSTER_HOST}"]
  }]
}
JSON
fi

if [ ! -e secrets/dns.env ]; then
  printf 'PORKBUN_API_KEY=\nPORKBUN_API_SECRET_KEY=\n' | create dns.env
  chmod 600 secrets/dns.env
  echo "Fill in secrets/dns.env with your Porkbun API key pair."
fi
