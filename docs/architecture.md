# Architecture

## Pipeline

```mermaid
flowchart TD
    A[Target URL] --> B[validateUrl]
    B --> C[fetchPage + fetchLlmsTxt]
    C --> D[parsePage  cheerio]
    D --> E1[analyzeMetadata]
    D --> E2[analyzeStructuredData]
    D --> E3[analyzeContent]
    D --> E4[analyzeIntegrity]
    E1 --> F[computeScore]
    E2 --> F
    E3 --> F
    E4 --> F
    F --> G[renderText / renderJson]
```

## Layering

| Layer        | Module(s)                      | Responsibility | Network? |
|--------------|--------------------------------|----------------|----------|
| Entry        | `cli.ts`                       | argument parsing, exit codes | no |
| Orchestration| `index.ts`                     | `audit()` / `auditSnapshot()` | only `audit()` |
| Network      | `fetch/*`                      | fetch HTML + `llms.txt`, validate URL | yes |
| Parse        | `parse/parsePage.ts`           | HTML → normalized `ParsedPage` | no |
| Analyze      | `analyze/*`                    | independent analyzers → `AnalyzerReport` | no |
| Score        | `score/score.ts`               | aggregate reports → `LLMReadinessScore` | no |
| Report       | `report/*`                     | render text / JSON | no |

**Key seam:** `auditSnapshot(snapshot)` is pure. Everything from parsing onward
is network-free and deterministic, so the entire analysis is unit-testable from
HTML fixtures with zero mocking. `audit(url)` is the thin network wrapper.

## Analyzers are independent

Each analyzer is a pure function `(ParsedPage[, PageSnapshot]) => AnalyzerReport`
and owns a fixed point budget. Adding a check means adding/editing one analyzer;
the scorer never changes. No shared mutable state.

## Scoring

The total is `round(sum(earned) / sum(possible) * 100)`, where each analyzer
contributes a fixed `possible` budget:

| Category         | Budget | Checks (points) |
|------------------|--------|-----------------|
| Metadata         | 22     | title (5), description (5), canonical (5), indexable (5), llms.txt (2) |
| Structured Data  | 30     | valid JSON-LD (10), Product (10), rich entities (10) |
| Content          | 25     | h1 (5), sections (5), visible FAQ (5), factual density (10) |
| Integrity        | 20     | name consistency (10), provenance (5), offer data (5) |

Weights are intentionally **transparent and editable**: they live as constants
in each analyzer, not in a config DSL.

### Signal maturity

Not every signal carries the same evidentiary weight, and the scoring reflects
that on purpose. Title, meta description, canonical, and indexability are
established, widely-honored web signals, so each is worth 5 points. `llms.txt`
is different: it is a real, published proposal (introduced September 2024 at
[llmstxt.org](https://llmstxt.org)) and a useful forward-looking convention, but
as of mid-2026 it remains community-managed, is not a formal standard, and is
not yet honored by the major LLM providers. Checking for it is legitimate — it
is a sound future proposal, not fiction — but weighting it equally with proven
signals would overstate its current impact. It is therefore scored at 2 points,
and its findings say so explicitly.

This is a deliberate stance for a tool that markets truthfulness: an honest
auditor should be honest about the maturity of its own metrics. As adoption data
shifts, these weights are meant to be revisited — they are constants in one
analyzer, by design (see ADR-0003).

### Factual density is a heuristic

`analyzeContent` scores factual density by comparing a small marketing-word
lexicon against concrete-fact signals (digits, units, currency). It is a
*signal of marketing-heavy, fact-light copy* — **not** a truth oracle. It is
deliberately simple so its verdicts are explainable.

## Trade-offs

- **No headless browser (Playwright) in MVP.** We fetch static HTML only, so
  SPA / client-rendered pages can still under-report. To stay honest about this,
  the parser runs a conservative client-rendering heuristic (`renderingHint`):
  when a framework fingerprint (`__NEXT_DATA__`, `__NUXT__`, an empty `#root`
  mount node, a "enable JavaScript" `noscript`, etc.) coincides with a thin
  body, the audit emits a non-scoring **advisory** telling the reader the score
  may understate the page. The score itself is never penalized for being CSR —
  that would conflate a measurement limit with a page defect. Full rendering
  remains a future opt-in `--render` flag backed by Playwright (see ADR-0002).
- **Product-centric scoring.** Optimized for e-commerce product pages. Non-product
  pages cannot earn the Integrity name-consistency points and are reported as
  "no Product to verify." A future page-type detector could swap rubrics.
- **Fixed weights over ML.** Predictable and auditable, at the cost of nuance.

## Failure points & latency

- Network fetch is the dominant latency cost (two requests: page + `llms.txt`),
  bounded by a 15s timeout with `AbortController`. A failed `llms.txt` probe
  never aborts the audit (treated as "not present").
- Parsing/analysis is O(size of HTML) and CPU-bound; negligible for typical pages.
- Malformed JSON-LD is swallowed at parse time and surfaces as "no valid JSON-LD"
  rather than crashing.

## Security (input validation & risks)

- **Input validation:** `validateUrl` accepts only `http`/`https`, rejecting
  `file:`, `data:`, `javascript:` and other schemes before they reach `fetch`.
- **Known risk — SSRF:** the tool fetches an arbitrary user-supplied URL, so it
  can be pointed at internal/metadata endpoints (e.g. `169.254.169.254`).
  *Acceptable for a locally-run developer CLI* where the operator chooses the
  target. **Mitigation required before any hosted/service deployment:** resolve
  the host and block private/link-local/loopback ranges, and constrain redirects.
- **Resource limits:** requests are time-bounded; a future hardening step is a
  max response-size cap to bound memory on hostile responses.
