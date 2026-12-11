#!/usr/bin/env bash
# Smoke test for a compiled mcpos binary: catalogue, service, vault, launcher and
# client sync.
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
# Stop the service and wait for it: Windows keeps its open database files locked
# until the process has exited, so remove the scratch folder with a few retries.
cleanup() {
  kill "$serve_pid" 2> /dev/null || true
  wait "$serve_pid" 2> /dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    rm -rf "$work" 2> /dev/null && return 0
    sleep 0.5
  done
  echo "warning: could not remove $work" >&2
}
trap cleanup EXIT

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

# Client sync: write a server into a Cursor config under a scratch home, keep the
# user's own entry, then put the file back.
mkdir -p "$work/home/.cursor"
printf '{"mcpServers": {"mine": {"command": "x"}}}\n' > "$work/home/.cursor/mcp.json"
home="$work/home"
if command -v cygpath > /dev/null; then home="$(cygpath -w "$home")"; fi
HOME="$home" USERPROFILE="$home" "$bin" install time --client cursor
grep -q '"mcpos-time"' "$work/home/.cursor/mcp.json"
grep -q '"mine"' "$work/home/.cursor/mcp.json"
HOME="$home" USERPROFILE="$home" "$bin" restore cursor
if grep -q '"mcpos-time"' "$work/home/.cursor/mcp.json"; then
  echo "restore left the mcpos-time entry behind" >&2
  exit 1
fi

# Health: status answers, a test of a server without its secret explains why,
# and doctor reports on the service (other checks depend on the runner).
"$bin" status > /dev/null
if "$bin" test brave-search 2> "$work/test.err"; then
  echo "test brave-search should have failed" >&2
  exit 1
fi
grep -q "mcpos secrets set brave-search BRAVE_API_KEY" "$work/test.err"
HOME="$home" USERPROFILE="$home" "$bin" doctor > "$work/doctor.out" || true
grep -Eq '^ok +mcpOS service +running' "$work/doctor.out"

# Web UI: the page is embedded in the binary and served with its security
# headers, and `mcpos ui` hands out a one-time sign-in link.
curl -fsS -D "$work/ui.headers" "http://127.0.0.1:$MCPOS_PORT/" > "$work/ui.html"
grep -q '<div id="root">' "$work/ui.html"
grep -qi "content-security-policy: default-src 'self'" "$work/ui.headers"
"$bin" ui --no-open | grep -Eq "^http://127\.0\.0\.1:$MCPOS_PORT/#code=[A-Za-z0-9_-]+$"

# The plaintext must not be anywhere in the data directory.
if grep -rqa 'smoke-token-value-1234' "$MCPOS_DATA_DIR"; then
  echo "plaintext secret found in the data directory" >&2
  exit 1
fi

echo "smoke test passed"
