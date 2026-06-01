# semantic-integrity

> Audit whether a webpage is **understandable, citable, and truthful** for AI answer engines (LLMs).

`semantic-integrity` is a developer-first CLI that scores how well a page is
represented to LLM-powered search and recommendation surfaces (AEO / GEO / LLMO).
It is **not** an SEO ranking hack. The goal is *correct representation*, not
manipulation — see [`docs/vision.md`](docs/vision.md).

## Install

```bash
npm install
npm run build
```

Requires Node.js >= 18.17 (uses the global `fetch`).

## Usage

```bash
# Run directly during development (no build step):
npm run dev -- https://example.com

# Or, after build / publish:
npx semantic-integrity https://example.com

# Machine-readable output:
semantic-integrity https://example.com --json

# CI gate: exit 1 if the score is below a threshold
semantic-integrity https://example.com --min-score 70
```

### Example output

```
LLM Readiness Score: 72/100
URL: https://example.com/products/tote

Metadata (20/25)
  ✓ Page title present — Taurillon Leather Tote
  ⚠ No llms.txt — https://example.com/llms.txt
...
```

## What it checks

| Category         | Points | Signals |
|------------------|--------|---------|
| Metadata         | 25     | title, description, canonical, indexability, `llms.txt` |
| Structured Data  | 30     | valid JSON-LD, `Product` schema, supporting entities |
| Content          | 25     | headings, visible FAQ, factual density (heuristic) |
| Integrity        | 20     | structured↔visible consistency, provenance, offer data |

Scoring rationale and weights: [`docs/architecture.md`](docs/architecture.md).

## Development

```bash
npm run typecheck   # tsc --noEmit
npm test            # vitest (no network — fixtures only)
```

## Status

MVP. Product-centric (target domain: luxury e-commerce). Known limitations and
roadmap are documented in [`docs/architecture.md`](docs/architecture.md).

## License

MIT
