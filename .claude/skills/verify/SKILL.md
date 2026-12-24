---
name: verify
description: Verify a change to semantic-integrity end to end with the built CLI (offline, batch, JSON, live HTTP, exit codes), then try to break it. Use before reporting any code change as done, before opening a pull request, and when reproducing a bug.
---

# Verify semantic-integrity

Unit tests run against `src/`. Users run `dist/`. Always verify the built CLI.

## 1. Run the baseline

```bash
npm ci   # only if node_modules is missing
bash .claude/skills/verify/scripts/verify.sh
```

It runs the typecheck, tests and build, then drives `dist/cli.js` against
`examples/demo/` and a throwaway HTTP server on 127.0.0.1. It needs no
internet access. A non-zero exit means the change is not done.

## 2. Exercise the change itself

The baseline does not know what you changed. Run the CLI on an input that
reaches the new behavior, and compare it with the same command on `main`.
If no fixture reaches it, add one under `tests/fixtures/`.

## 3. Try to break it

Pick the cases that apply to the change:

- Input: empty file, malformed HTML, malformed JSON-LD, non-UTF-8 bytes, a page over `--max-bytes`
- Text: Japanese prices and stock phrases, very long titles, control characters in page text
- Network: redirect, 404, 429 with `Retry-After`, timeout, connection refused
- Modes: the same page through `--file`, `--stdin` and HTTP should agree on findings
- False positives: a legitimate page must not trip the integrity gate

## 4. Report

State the commands you ran, their exit codes, and the relevant output lines.
Say what you did not test. Never report "should work".

If a check fails for a reason unrelated to your change, say so and show that
it also fails on `main`. Do not weaken or delete a check to make it pass.
