#!/usr/bin/env bash
# End-to-end check of the built CLI. Offline except for a loopback server.
set -uo pipefail
cd "$(dirname "$0")/../../../.."

WORK=$(mktemp -d)
SERVER_PID=""
cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT

failures=0

# check <label> <expected exit code> <expected text or ""> <command...>
check() {
  local label=$1 want_code=$2 want_text=$3
  shift 3
  "$@" >"$WORK/out" 2>&1
  local code=$?
  if [ "$code" -ne "$want_code" ]; then
    echo "FAIL  $label: exit $code, expected $want_code"
  elif [ -n "$want_text" ] && ! grep -qF -- "$want_text" "$WORK/out"; then
    echo "FAIL  $label: output lacks \"$want_text\""
  else
    echo "ok    $label"
    return
  fi
  tail -n 15 "$WORK/out" | sed 's/^/      /'
  failures=$((failures + 1))
}

check "typecheck" 0 "" npm run --silent typecheck
check "unit tests" 0 "" npm test --silent
# Build from scratch so stale files in dist/ cannot hide a problem.
rm -rf dist
check "build" 0 "" npm run --silent build

CLI=(node dist/cli.js)
DEMO=examples/demo

check "--version matches package.json" 0 "$(node -p 'require("./package.json").version')" "${CLI[@]}" --version
check "clean page passes" 0 "LLM Readiness Score: 100/100" "${CLI[@]}" --file $DEMO/clean.html
check "injected page trips the gate" 0 "INTEGRITY FAIL" "${CLI[@]}" --file $DEMO/injected.html
check "--min-score fails the build" 1 "" "${CLI[@]}" --file $DEMO/injected.html --min-score 70
check "JSON carries the verdict" 0 '"verdict": "FAIL"' "${CLI[@]}" --file $DEMO/injected.html --json
check "batch reports every page" 2 "2 PASS, 1 FAIL, 1 ERROR" "${CLI[@]}" --file -r $DEMO/batch
check "missing file is an error" 2 "ENOENT" "${CLI[@]}" --file "$WORK/none.html"
check "file: URL is refused" 2 "Unsupported protocol" "${CLI[@]}" file:///etc/passwd

cat >"$WORK/server.mjs" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";

const [page, portFile] = process.argv.slice(2);
const server = http.createServer((req, res) => {
  if (req.url === "/page") {
    res.writeHead(200, { "content-type": "text/html" }).end(readFileSync(page));
  } else if (req.url === "/redirect") {
    res.writeHead(302, { location: "/page" }).end();
  } else {
    res.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1", () => writeFileSync(portFile, String(server.address().port)));
JS
node "$WORK/server.mjs" $DEMO/clean.html "$WORK/port" &
SERVER_PID=$!
for _ in $(seq 50); do [ -s "$WORK/port" ] && break; sleep 0.1; done

if [ -s "$WORK/port" ]; then
  BASE="http://127.0.0.1:$(cat "$WORK/port")"
  check "live page" 0 "LLM Readiness Score:" "${CLI[@]}" "$BASE/page" --delay 0
  check "redirect is followed" 0 "\"finalUrl\": \"$BASE/page\"" "${CLI[@]}" "$BASE/redirect" --delay 0 --json
  check "404 is not audited" 2 "HTTP 404" "${CLI[@]}" "$BASE/none" --delay 0
else
  echo "FAIL  loopback server did not start"
  failures=$((failures + 1))
fi

echo
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo "All checks passed"
