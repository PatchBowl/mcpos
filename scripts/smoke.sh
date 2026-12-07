#!/usr/bin/env bash
# Smoke test for a compiled mcpos binary: catalogue, service, vault and launcher.
# Usage: scripts/smoke.sh ./dist/mcpos
set -euo pipefail

bin="$1"
work="$(mktemp -d)"
export MCPOS_DATA_DIR="$work/data"
export MCPOS_PORT="${MCPOS_PORT:-47337}"
export MCPOS_MASTER_KEY="$("$bin" secrets generate-key)"

"$bin" --version
"$bin" catalog list > /dev/null
"$bin" catalog show github > /dev/null

"$bin" serve 2> "$work/serve.log" &
serve_pid=$!
trap 'kill "$serve_pid" 2> /dev/null || true; rm -rf "$work"' EXIT

for _ in $(seq 1 40); do
  if "$bin" runs > /dev/null 2>&1; then break; fi
  sleep 0.25
done

printf 'smoke-token-value-1234' | "$bin" secrets set github GITHUB_PERSONAL_ACCESS_TOKEN
"$bin" secrets list github | grep -Eq 'GITHUB_PERSONAL_ACCESS_TOKEN +token +yes +yes'

# A server with a missing secret must refuse to start, and say how to fix it.
if "$bin" run brave-search 2> "$work/run.err"; then
  echo "run brave-search should have failed" >&2
  exit 1
fi
grep -q "mcpos secrets set brave-search BRAVE_API_KEY" "$work/run.err"

# The plaintext must not be anywhere in the data directory.
if grep -rqa 'smoke-token-value-1234' "$MCPOS_DATA_DIR"; then
  echo "plaintext secret found in the data directory" >&2
  exit 1
fi

echo "smoke test passed"
