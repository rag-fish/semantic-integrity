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
  # cat -v: a failing output may hold the raw control characters it is reported for.
  tail -n 15 "$WORK/out" | cat -v | sed 's/^/      /'
  failures=$((failures + 1))
}

# check_escaped <label> <expected exit code> <command...>
# The output must show page control characters as \uXXXX and hold no raw one
# (C0 except newline, DEL, C1, line separators, bidirectional overrides).
check_escaped() {
  local label=$1 want_code=$2
  shift 2
  check "$label" "$want_code" '\u001b' "$@"
  # Node, not grep -P: BSD grep on macOS has no -P.
  if ! node -e '
    const output = require("node:fs").readFileSync(process.argv[1], "utf8");
    process.exit(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(output) ? 1 : 0);
  ' "$WORK/out"; then
    echo "FAIL  $label: raw control characters in the output"
    failures=$((failures + 1))
  fi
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
node -e 'process.stdout.write("<div>".repeat(100000))' >"$WORK/deep.html"
check "deeply nested page is not audited" 2 "nests more than 512 elements deep" "${CLI[@]}" --file "$WORK/deep.html"
node -e 'process.stdout.write("<p>" + Array.from({ length: 500 }, (_, i) => `<b a${i}>`).join("") + "<p>x".repeat(12000))' >"$WORK/copies.html"
check "page of copied tags is not audited" 2 "copy more than 1,000,000 characters" "${CLI[@]}" --file "$WORK/copies.html"
check "file: URL is refused" 2 "Unsupported protocol" "${CLI[@]}" file:///etc/passwd

# Hostile text in a title and in a file name: clear screen, set window title, C1 CSI, forged line.
mkdir "$WORK/hostile"
HOSTILE_TITLE=$(printf 'T\033[2J\033]0;pwned\007\302\2331m\nForged line')
printf '<html><head><title>%s</title></head><body><h1>x</h1></body></html>' "$HOSTILE_TITLE" \
  | tee "$WORK/hostile/page.html" >"$WORK/hostile/$(printf 'n\033[31m.html')"
check_escaped "text report escapes page text" 0 "${CLI[@]}" --file "$WORK/hostile/page.html"
check_escaped "batch table escapes file names" 2 "${CLI[@]}" --file -r "$WORK/hostile"
check_escaped "batch details escape page text" 0 "${CLI[@]}" --file -r "$WORK/hostile" --base-url https://example.com --details
check_escaped "JSON escapes page text" 0 "${CLI[@]}" --file "$WORK/hostile/page.html" --json
"${CLI[@]}" --file "$WORK/hostile/page.html" --json >"$WORK/hostile.json"
check "JSON is lossless" 0 "" node -e '
  const { findings } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  process.exit(findings.some((f) => f.detail === process.argv[2]) ? 0 : 1);
' "$WORK/hostile.json" "$HOSTILE_TITLE"

cat >"$WORK/server.mjs" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";

const [page, portFile] = process.argv.slice(2);
const server = http.createServer((req, res) => {
  if (req.url === "/page") {
    res.writeHead(200, { "content-type": "text/html" }).end(readFileSync(page));
  } else if (req.url === "/redirect") {
    res.writeHead(302, { location: "/page" }).end();
  } else if (req.url === "/hostile-reason") {
    // Raw socket: node:http refuses to send control characters in a reason phrase.
    res.socket.end("HTTP/1.1 503 Down\x1b[2J\r\ncontent-length: 0\r\n\r\n");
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
  check_escaped "error message escapes the HTTP reason" 2 "${CLI[@]}" "$BASE/hostile-reason" --delay 0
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
