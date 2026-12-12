#!/bin/bash
# One command for the local demo: devnet, a fresh vault, the endpoint and the web
# app. Devnet only: it uses throwaway keys. Ctrl-C stops everything it started.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DEMO="$ROOT/.demo"
mkdir -p "$DEMO"
export PATH="$HOME/.cargo/bin:$PATH"
devnet_up() { curl -s -m 3 http://localhost:8080/api/v1/epochs/latest/parameters | grep -q min_fee; }

PIDS=()
trap 'for p in "${PIDS[@]:-}"; do kill "$p" 2>/dev/null || true; done' EXIT

if ! devnet_up; then
  echo "▶ starting the local devnet (log: .demo/devnet.log)"
  (cd "$ROOT" && exec just -f devnet/Justfile dev) > "$DEMO/devnet.log" 2>&1 &
  PIDS+=($!)
  for _ in $(seq 1 80); do devnet_up && break; sleep 3; done
  devnet_up || { echo "devnet did not start, see .demo/devnet.log"; exit 1; }
  sleep 10 # let the faucet and indexer settle
fi
grep -q '^INDEXER_URL=http://localhost' "$ROOT/.env" || { echo ".env does not point at a local devnet; refusing to run"; exit 1; }

echo "▶ building"
(cd "$ROOT" && just build) > "$DEMO/build.log" 2>&1 || { tail -20 "$DEMO/build.log"; exit 1; }
[ -f "$DEMO/keys.env" ] || (cd "$ROOT/off-chain" && node scripts/demo-keys.mjs) > "$DEMO/keys.env"
# shellcheck disable=SC1091
source "$DEMO/keys.env"
export AGENT_MNEMONIC API_KEY MNEMONIC="$OWNER_MNEMONIC"
export ALLOWLIST_FILE="$DEMO/allowlist.json"
echo "$ALLOWLIST" > "$ALLOWLIST_FILE"

cd "$ROOT/off-chain"
echo "▶ creating a fresh vault: 100 ADA, 10 ADA per day, 7 days"
rm -f settings.json
npx tsx src/cli.ts settings-init > "$DEMO/setup.log" 2>&1 || { tail -20 "$DEMO/setup.log"; exit 1; }
OWNER_KEY_HASH=$(npx tsx src/vault-cli.ts vault-owner-key | tail -1)
AGENT_KEY_HASH=$(npx tsx src/vault-cli.ts vault-agent-key | tail -1)
npx tsx src/vault-cli.ts vault-create 100 10 7 "$ALLOWLIST_FILE" "$AGENT_KEY_HASH" >> "$DEMO/setup.log" 2>&1 || { tail -20 "$DEMO/setup.log"; exit 1; }
export OWNER_KEY_HASH

echo "▶ starting the endpoint on :8787"
npx tsx src/server.ts > "$DEMO/server.log" 2>&1 &
PIDS+=($!)

echo "▶ starting the web app on http://localhost:3000"
cd "$ROOT/frontend"
[ -d node_modules ] || npm install
VAULT_API_URL=http://localhost:8787 VAULT_API_KEY="$API_KEY" npm run dev
