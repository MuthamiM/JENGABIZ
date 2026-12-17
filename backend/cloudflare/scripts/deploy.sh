#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

export NO_PROXY='*'
export no_proxy='*'
unset HTTP_PROXY HTTPS_PROXY http_proxy https_proxy || true

if [ -n "${WRANGLER_BIN:-}" ]; then
  WCMD=("$WRANGLER_BIN")
elif [ -x "./node_modules/.bin/wrangler" ]; then
  export WRANGLER_BIN="./node_modules/.bin/wrangler"
  WCMD=("$WRANGLER_BIN")
elif command -v wrangler >/dev/null 2>&1; then
  export WRANGLER_BIN="$(command -v wrangler)"
  WCMD=("$WRANGLER_BIN")
elif [ -x "/home/cantroll/.npm/_npx/32026684e21afda6/node_modules/.bin/wrangler" ]; then
  export WRANGLER_BIN="/home/cantroll/.npm/_npx/32026684e21afda6/node_modules/.bin/wrangler"
  WCMD=("$WRANGLER_BIN")
else
  WCMD=(npx -y wrangler@4.141.0)
fi

echo "Checking Cloudflare Wrangler auth..."
if ! "${WCMD[@]}" whoami >/dev/null 2>&1; then
  echo "Not logged in yet — opening Cloudflare login in your browser..."
  "${WCMD[@]}" login
fi
"${WCMD[@]}" whoami

echo "Running Worker tests..."
node --test test/worker.test.mjs

echo "Migrating D1 schema/data, TeleDrive media, APKs, and secrets first..."
node scripts/migrate-from-docker.mjs "$@"

echo "Deploying JengaBiz Worker + Static Assets + domain routes..."
"${WCMD[@]}" deploy

echo "Done! Verify https://jengabiz.mftechnologies.org/health and https://jengabiz.mftechnologies.org/downloads/latest.json"
