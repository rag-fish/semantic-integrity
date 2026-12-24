# Design principles

The interface is a terminal report and a JSON document.

- **Verdict first.** The integrity banner and the score come before any detail.
- **Findings name evidence.** Quote both conflicting values, not just the rule.
- **Never rely on color.** Severity is carried by the symbol (`✓ ⚠ ✗ • ‼`).
- **Text is for people, JSON is for programs.** Text may collapse or truncate;
  JSON carries every finding and follows [json-output.md](json-output.md).
- **Errors name the cause** (DNS, TLS, timeout, HTTP status) and say that the
  page was not audited.
- **Plain wording.** Short sentences, no marketing, no blame.

Layering and module boundaries are in [architecture.md](architecture.md). Keep
`auditSnapshot()` pure and the network code inside `src/fetch/`.
