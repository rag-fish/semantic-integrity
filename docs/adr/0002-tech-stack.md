# ADR-0002: MVP technical stack

- **Status:** Accepted
- **Date:** 2026-06-02

## Context

The MVP is a CLI that fetches a page and produces a readability/integrity score.
Priorities: human-readable code, fast iteration, minimal abstraction.

## Decision

- **TypeScript + Node.js (ESM, NodeNext)** — typed core, single language.
- **Commander** — mature, minimal CLI parsing.
- **Cheerio** — server-side HTML parsing without a browser engine.
- **Zod** — validate the loosely-typed JSON-LD shapes we depend on.
- **Vitest** — fast, TS-native tests.
- **Native `fetch`** (Node >= 18.17) — no HTTP client dependency.

**Rejected for MVP:** Playwright / headless browsers. Static HTML covers most
audit signals; rendering adds heavy deps and latency. Revisit behind an opt-in
`--render` flag if SPA coverage becomes necessary.

## Consequences

- Small dependency surface, easy to read and test.
- Client-rendered (SPA) pages will under-report until rendering is added.
- ESM + NodeNext requires `.js` import specifiers in source (handled uniformly).
