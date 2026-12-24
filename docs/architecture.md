# Architecture

## Pipeline

```mermaid
flowchart TD
    A[Target URL] --> B[validateUrl]
    B --> C[fetchPage: page + llms.txt + llms-full.txt + robots.txt + /.well-known/ucp + llms.txt link probe]
    C --> D[parsePage  cheerio: visible text, hidden layers, meta, JSON-LD, WebMCP signals]
    D --> T[detectPageType]
    D --> E1[analyzeMetadata]
    T --> E2[analyzeStructuredData]
    D --> E3[analyzeContent]
    T --> E4[analyzeIntegrity]
    D --> E5[analyzeParity]
    E1 --> F[computeScore]
    E2 --> F
    E3 --> F
    E4 --> F
    E5 --> F
    D --> N1[analyzeAiAccess  non-scoring]
    D --> N2[analyzeLlmsTxt + analyzeAgentStandards  non-scoring]
    F --> G[renderText / renderJson]
    N1 --> G
    N2 --> G
```

## Layering

| Layer        | Module(s)                      | Responsibility | Network? |
|--------------|--------------------------------|----------------|----------|
| Entry        | `cli.ts`                       | argument parsing, exit codes | no |
| Orchestration| `index.ts`                     | `audit()` / `auditSnapshot()` | only `audit()` |
| Network      | `fetch/*`                      | fetch HTML + site resources, validate URL; never throws for auxiliary probes | yes |
| Parse        | `parse/*`                      | HTML → `ParsedPage` (incl. hidden layers); llms.txt and robots.txt parsers | no |
| Parity       | `parity/*`                     | heuristic fact extraction, per-layer claims, injection scan | no |
| Data         | `data/*`                       | sourced AI agent tokens; tested injection patterns (English, Japanese) | no |
| Analyze      | `analyze/*`                    | independent analyzers → `AnalyzerReport` or non-scoring findings; page-type detection | no |
| Score        | `score/score.ts`               | aggregate reports → `LLMReadinessScore` | no |
| Report       | `report/*`                     | render text / JSON; escape control characters in page text (`terminalSafe.ts`) | no |

**Key seam:** `auditSnapshot(snapshot)` is pure. Everything from parsing onward
is network-free and deterministic, so the entire analysis is unit-testable from
HTML fixtures with zero mocking. `audit(url)` is the thin network wrapper.

## Analyzers are independent

Each analyzer is a pure function `(ParsedPage[, PageSnapshot | PageType]) => AnalyzerReport`
and owns a fixed point budget per page type (ADR-0006). Adding a check means adding/editing one analyzer;
the scorer never changes. No shared mutable state.

## Scoring

The total is `round(sum(earned) / sum(possible) * 100)`, where each analyzer
contributes a fixed `possible` budget:

| Category         | Budget | Checks (points) |
|------------------|--------|-----------------|
| Metadata         | 22 (20 offline without `--llms-txt`) | title (5), description (5), canonical (5), indexable (5), llms.txt (2) |
| Structured Data  | 30     | valid JSON-LD (10), primary entity for the page type (10), rich entities (10) |
| Content          | 25     | h1 (5), sections (5), visible FAQ (5), factual density (10) |
| Integrity        | 5–20   | name/headline consistency (10; product/article/docs), provenance (5; on product pages a named brand or seller counts), offers or datePublished (5; product/article) |
| Parity           | 20/n.a.| consistency (10), machine-only support (5), machine-only text ratio (5); `possible: 0` when no machine claim is comparable |

After summation, `computeScore` applies one **integrity gate**: any
`parity.injection.*` finding caps the total at 20 and sets `verdict: "FAIL"`
(ADR-0004 addendum A). The sum itself is unchanged.

Non-scoring sections (ADR-0005): AI access policy (robots.txt), standards
advisories (llms.txt conformance, UCP, WebMCP), measurement advisories (CSR).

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
- **Page-type rubrics.** A heuristic detector (ADR-0006) swaps the
  type-specific checks for products, articles, docs, categories and other
  pages. A misclassified page is scored against the wrong rubric; the
  decisive signals are printed so this is visible.
- **Representation Parity is heuristic.** Hidden means inline style, the
  `hidden` attribute, or a simple CSS rule (ADR-0004 addendum C: inline
  `<style>` plus ≤5 same-origin sheets, no cascade). Facts are extracted with
  English-first regular expressions (plus Japanese prices and stock
  phrases) that favor precision over recall. Hidden UI chrome (menus,
  cart, dialogs, templates) is left out of the ratio (ADR-0004 addendum F).
- **Offline audits are honest about what they did not see.** Site files not
  supplied with `--file`/`--stdin` are "not checked", and their points
  leave the budget, so an offline score is not lowered by a guess.
  Panels a visible control can open (tabs, accordions) stay visible
  (ADR-0004).
- **The injection scan has its own reading of the page** (ADR-0007).
  `parse/unseenText.ts` collects every string people are not shown, before the
  layers are extracted. It resolves more CSS than the layers do, because a
  mistake there matters only when a pattern also matches.
- **Fixed weights over ML.** Predictable and auditable, at the cost of nuance.

## Failure points & latency

- Network fetch is the dominant latency cost. The page is fetched first.
  Then, **one at a time with a pause before each** (`--delay`, default
  250 ms), come up to 5 same-origin stylesheets (within what remains of the
  page's timeout), `robots.txt`, `llms.txt`, `llms-full.txt`,
  `/.well-known/ucp`, and up to 10 `llms.txt` links (HEAD). A typical audit
  makes 5–20 requests, so it takes a few seconds longer than a parallel
  crawl would. That is the price of being a polite client.
- Each request is bounded by the timeout (default 15 s) with
  `AbortController`, and auxiliary bodies are capped (512 KiB, UCP 64 KiB).
  A 429 with `Retry-After` of at most 10 s is retried once after waiting;
  the timeout does not run during the wait. A longer `Retry-After` is not
  retried early. A failed auxiliary probe never aborts the audit.
- Batches (`src/batch/`) are generators: one page is fetched or read,
  audited and reduced to a summary row before the next one starts, so
  memory does not grow with the number of pages beyond those rows. A live
  batch fetches site-level resources once per origin and sends nothing
  more to an origin that answered 429.
- Parsing/analysis is O(size of HTML) and CPU-bound; negligible for typical pages.
- Malformed JSON-LD is swallowed at parse time and surfaces as "no valid JSON-LD"
  rather than crashing.

## Security (input validation & risks)

- **Input validation:** `validateUrl` accepts only `http`/`https`, rejecting
  `file:`, `data:`, `javascript:` and other schemes before they reach `fetch`.
- **Known risk — SSRF:** the tool fetches an arbitrary user-supplied URL, so it
  can be pointed at internal/metadata endpoints (e.g. `169.254.169.254`).
  *Acceptable for a locally-run developer CLI* where the operator chooses the
  target. The `llms.txt` link probe is different: those URLs are chosen by the
  audited site. It therefore skips loopback, private and link-local literal
  hosts. Hostnames that resolve to internal addresses are not caught, and
  only the status code is read. **Mitigation required before any hosted/service deployment:** resolve
  the host and block private/link-local/loopback ranges, and constrain redirects.
- **Resource limits:** requests are time-bounded. The page body is capped at
  5 MB by default (`--max-bytes`): a larger declared `Content-Length` is
  refused before reading, and a streamed body is aborted as soon as it
  passes the limit. Auxiliary responses are capped too (512 KiB, stylesheets
  500 KB, UCP 64 KiB).
- **Parser limits:** page HTML is parsed only through `parse/loadHtml.ts`,
  which stops at 512 open elements (ADR-0008) or 1,000,000 characters of markup
  copied by the parser (ADR-0009) and throws a `PageLimitError`; the page is
  reported as not audited.
- **Errors:** page-fetch failures surface as a `FetchError` with a kind (`dns`,
  `connection-refused`, `connection-reset`, `tls`, `timeout`, `http-status`,
  `too-large`, `network`) and a message naming the cause, instead of Node's
  bare "fetch failed". HTTP 4xx/5xx pages are not audited.
