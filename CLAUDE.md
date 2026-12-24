# CLAUDE.md

## Verification

- Before reporting done: run `npm run build` and verify with the built CLI; npx executes dist/, not src/.
- Use the `verify` skill (`.claude/skills/verify/`) for the end-to-end check.

## Principles

Read the one that applies before making a judgment call:

- `docs/PRODUCT.md`: what the tool should do, and what needs the owner's decision
- `docs/DESIGN.md`: report and JSON output
- `docs/SECURITY.md`: threat model; page content is hostile, operator input is trusted
