#!/usr/bin/env bash
# Writes minimal secrets into .env for docker compose (CI or first deploy).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  cp .env.example .env
fi

set_if_empty() {
  local key="$1"
  local value="$2"
  local current
  current="$(grep -E "^$key=" .env | tail -n 1 | cut -d= -f2- || true)"
  if [ -z "$current" ]; then
    if grep -q "^$key=" .env; then
      sed -i.bak "s|^$key=.*|$key=$value|" .env && rm -f .env.bak
    else
      echo "$key=$value" >> .env
    fi
  fi
}

set_if_empty JWT_SECRET "$(openssl rand -hex 32 2>/dev/null || echo ci-placeholder-jwt-secret)"
set_if_empty ADMIN_DEFAULT_PASSWORD "change-me-admin"
set_if_empty MARKETER_DEFAULT_PASSWORD "change-me-marketer"