#!/bin/bash
# The web app against preprod: starts the agent endpoint and the Next.js app.
# Needs off-chain/.env and off-chain/settings.json (see README). Ctrl-C stops both.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
[ -f "$ROOT/off-chain/.env" ] || { echo "off-chain/.env is missing: copy off-chain/.env.example and fill it in"; exit 1; }
[ -f "$ROOT/off-chain/settings.json" ] || { echo "off-chain/settings.json is missing: run 'just -f off-chain/Justfile settings-init' and create a vault first"; exit 1; }
if grep -q '^INDEXER_URL=http' "$ROOT/.env"; then echo ".env points at a local devnet; run 'just -f devnet/Justfile clean' first"; exit 1; fi
[ -d "$ROOT/off-chain/node_modules" ] || (cd "$ROOT/off-chain" && npm install)
[ -d "$ROOT/frontend/node_modules" ] || (cd "$ROOT/frontend" && npm install)

set -a
# shellcheck disable=SC1091
. "$ROOT/off-chain/.env"
set +a

(cd "$ROOT/off-chain" && npm run --silent bundle-blueprint && exec npx tsx src/server.ts) &
SERVER=$!
trap 'pkill -P $SERVER 2>/dev/null; kill $SERVER 2>/dev/null || true' EXIT

cd "$ROOT/frontend"
VAULT_API_URL="http://localhost:${PORT:-8787}" VAULT_API_KEY="$API_KEY" npm run dev
