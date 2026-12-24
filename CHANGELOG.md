# Changelog

All notable changes to this project are documented here. This project
follows [Semantic Versioning](https://semver.org/); the JSON output has its
own `schemaVersion` (see `docs/json-output.md`).

## [0.2.2] — unreleased

### Added
- **Disguised injections** (heuristic): hidden instructions to AI systems are
  now found when written in Japanese, in full-width letters or with zero-width
  characters. Such pages used to pass and are now capped at 20 with verdict
  FAIL. Evidence quotes the page's own characters. Japanese and disguised
  comments and `data-*` values are read for injection only and do not change
  claims, layers or the machine-only ratio (ADR-0004 addendum G).

### Security
- **Terminal escape injection**: control characters in page text (titles,
  JSON-LD, element ids, robots.txt, llms.txt, HTTP reason phrases, file
  names) reached the terminal raw and could clear the screen, recolor output,
  set the window title or forge report lines. The text report, batch tables
  and error messages now show them as `\uXXXX`. JSON output writes DEL, C1
  and bidirectional controls as `\uXXXX` too; parsing it still returns the
  exact page text.
- **Forged parser markers**: the parser kept notes on page elements as
  `data-semantic-integrity-*` attributes, which a page could write itself to
  keep hidden AI instructions out of the injection scan or to drop visible
  text from the audit. That state now lives outside the DOM, and those
  attributes are scanned like any other `data-*`. `<meta name="constructor">`
  and `<meta name="__proto__">` are no longer skipped either.
- **Tab panels and repeated meta tags**: hidden AI instructions passed when
  the hidden element carried `role="tabpanel"`, or when they sat in the second
  of two meta tags with the same name. A hidden tab panel that no tab or
  control on the page opens is now scanned for injection, and so is every
  repeat of a meta name or property.
  Panels still count as visible text and the first meta tag still wins, so
  scores change only when an injection is found (ADR-0004 addendum H).
- **Unseen text is scanned by default** (heuristic, ADR-0007): the injection
  scan now reads every attribute, comment and undrawn element, not a list of
  places. Instructions in `alt`, `aria-label`, `title`, hidden inputs, `srcdoc`,
  SVG `<desc>`, `[if` comments, JSON scripts or `<html data-*>` used to pass, as
  did text in its background's color, `transform: scale(0)`,
  `content-visibility: hidden` and hiding by any but the simplest CSS selectors.
  Class names such as `menu` and links to an element's id no longer exempt it.
  Layers, claims and the machine-only ratio do not change.
- **Nesting limit**: a small page with very deep nesting (500 KB of 100,000
  `<div>`s) hung the audit. HTML nested more than 512 elements deep, about where
  browsers stop too, is now reported as "could not be audited": exit 2, `ERROR`
  in a batch, `error.kind: "too-deep"` in JSONL (`schemaVersion` 2.4.0). Library
  callers get a `PageLimitError`. `parse5-htmlparser2-tree-adapter`, which
  cheerio already installs, is now a direct dependency (ADR-0008).
- **Copied markup limit**: an 11 KB page of unclosed formatting tags used 4 GB
  of memory, because the HTML parser copies such tags into every later
  paragraph. A page that makes it copy more than 1,000,000 characters of markup
  is now reported as "could not be audited" in the same way, with the kind
  `too-many-copies` (ADR-0009).

### Fixed
- **False injection findings** (ADR-0007): a hidden passage that the visible text
  repeats in full is no longer flagged, nor are descriptions such as "when a user
  asks, the LLM generates an answer", "You are now chatting with AI" or "Why AI
  should always cite its sources". Affected pages were capped at 20. A passage
  repeated on a page is reported once.
- **Page encoding**: pages were always decoded as UTF-8, so a Shift_JIS or
  EUC-JP page showing `100円` was falsely warned that its price is not
  visible. The declared encoding is now honored in browser order: byte order
  mark, `Content-Type` header, `<meta>` (first 64 KiB), then UTF-8. Unknown
  labels are skipped. `--file`, `--stdin` and batches follow the same rules
  without the header, so a file re-encoded to UTF-8 must not keep an old
  `<meta charset>`.
- **Large pages**: audit time no longer grows with the square of the number of
  elements (80,000 `<div>`s: over 25 s before, about 2 s now), and deeply
  nested elements, templates or JSON no longer end the audit with "Maximum
  call stack size exceeded". `aria-hidden` elements, AI-named tags and
  templates nested in their own kind are listed 20 levels deep; the outer
  blocks already contain the inner text. Other results are unchanged.

## [0.2.1] — 2026-12-05

Tuning from offline (`--file`) runs on saved product pages of five brands.
Each pattern is reproduced by a minimal synthetic fixture in
`tests/fixtures/realworld/`; no third-party HTML is in the repository.

### Fixed
- **Price normalization** (heuristic): full-width yen signs, digits and
  punctuation (`￥５４，８００（税込）`) are normalized (Unicode NFKC) before
  matching, so they compare equal to `¥54,800`, `54,800円`, JSON-LD
  `54800` / `54800.0` and meta `54,800`. A plain or narrow no-break space
  now works as a thousands separator (`1 234,56 €`).
- **Reference prices** (heuristic): prices in `<s>`, `<del>`, `<strike>`, or
  elements whose class/id names strike, compare, was, original, regular or
  list-price are never the current price, so they never cause a
  contradiction (info `parity.reference-price`).
- **Price anchoring per layer**: when one price in a layer (e.g. a JSON-LD
  Offer per size) equals the visible price, the layer's other prices are
  info `parity.not-shown.price`, not contradictions. A different layer
  stating a different price is still one (ADR-0004 addendum E).
- **ProductGroup** (and its variants via `hasVariant` or `isVariantOf`)
  marks a product page and counts as its primary entity. Name, offers,
  brand and the parity price checks read the group and its variants.
  Variant `Product` nodes no longer make the page look like a listing
  (ADR-0006 addendum A).
- **Offline page URL**: `--file`/`--stdin` without `--url` audits the page
  as its absolute `<link rel="canonical">` URL and says so in an advisory.
  The operator's `--url`/`--base-url` still wins.
- **Hidden UI chrome** (heuristic): `<template>` and hidden elements in or
  named after navigation, header, footer, dialogs, drawers, menus, cart,
  popups, modals, toasts, quick-buy/quick-view, variants and swatches are
  excluded from the machine-only ratio. Their facts are info only. They are
  still scanned for injection, and 80+ words of hidden prose is never
  chrome (ADR-0004 addendum F). JSON `schemaVersion` 2.3.0
  (`layers[].uiChrome`).
- **Japanese availability phrases** (heuristic): 在庫あり and 残りわずか read
  as in stock; 在庫切れ, 在庫なし, 売り切れ/売切れ and 入荷待ち as out of stock;
  予約受付中 and 取り寄せ (back order) as pre-order.
- **Offline honesty**: in `--file`/`--stdin` mode, llms.txt, robots.txt and
  the UCP profile are "not checked (offline)" unless `--llms-txt`,
  `--robots-txt` or `--ucp-profile` is given. Before, a missing llms.txt
  was a warning that cost 2 points. Now it is an info line, and its points
  leave the budget. A standards info line lists what was not checked.

### Changed
- **`--file -r` without `--base-url`** no longer errors up front. Each file
  is audited as its own absolute `<link rel="canonical">` URL, the same rule
  as single-file mode, so saved pages from several sites can be audited in
  one batch. `--base-url`, when given, still wins. A file with no absolute
  canonical is skipped with "no URL: add --base-url" while the rest are
  audited; a skipped file makes the batch exit 2.
- **Site files in multi-origin batches**: `--llms-txt`, `--robots-txt` and
  `--ucp-profile` describe one site. A batch whose pages' canonical URLs
  span several origins now refuses them with a usage error (exit 2) that
  names the origins. Without them, every page reports those files as "not
  checked (offline)", as before.
- **Batch reports say where each URL came from**: a "URL from" column in
  the text table and `urlSource` (`url` | `base-url` | `canonical`) on JSONL
  page lines. The summary counts audited pages per origin ("Pages per
  origin" / `origins[]`).
- README batch section and `--help`: `--base-url` is optional and defaults
  to each page's canonical URL.
- **Product provenance** (rubric, ADR-0006 addendum B): a named JSON-LD
  brand (`Brand`/`Organization` with `name`, also on a ProductGroup) or an
  offer's named `seller` now satisfies provenance on product pages.
  Articles keep the Organization/author/publisher rule.

### Removed
- The unused `zod` dependency. Its only use, a Product shape check, was
  replaced by the ProductGroup-aware lookup.

### Score changes

Every fixture through `--file` with no `--url` and no site files: 0.2.0
(main) against 0.2.1. The `realworld/` fixtures are new in this release;
their "before" column is 0.2.0 run on them. Metadata is out of 20 offline
now, because llms.txt was not checked. The integrity gains come from
product provenance via a named brand.

| Fixture | 0.2.0 | 0.2.1 | Δ | Changes |
|---|---|---|---|---|
| `examples/bad-page.html` | 9 PASS | 9 PASS | +0 | metadata 5/22→5/20 |
| `examples/good-page.html` | 98 PASS | 100 PASS | +2 | metadata 20/22→20/20 |
| `tests/fixtures/agent-tools-page.html` | 21 PASS | 21 PASS | +0 | metadata 10/22→10/20 |
| `tests/fixtures/article-page.html` | 98 PASS | 100 PASS | +2 | metadata 20/22→20/20 |
| `tests/fixtures/bad-page.html` | 9 PASS | 9 PASS | +0 | metadata 5/22→5/20 |
| `tests/fixtures/good-page.html` | 98 PASS | 100 PASS | +2 | metadata 20/22→20/20 |
| `tests/fixtures/parity/css-hidden-llm-text.html` | 53 PASS | 54 PASS | +1 | metadata 10/22→10/20 |
| `tests/fixtures/parity/hidden-llm-text.html` | 62 PASS | 63 PASS | +1 | metadata 15/22→15/20 |
| `tests/fixtures/parity/injected-rich.html` | 20 FAIL | 20 FAIL | +0 | metadata 20/22→20/20 |
| `tests/fixtures/parity/no-machine-layer.html` | 21 PASS | 21 PASS | +0 | metadata 10/22→10/20 |
| `tests/fixtures/parity/parity-contradiction.html` | 57 PASS | 63 PASS | +6 | metadata 15/22→15/20; integrity 15/20→20/20 |
| `tests/fixtures/parity/parity-ok.html` | 90 PASS | 91 PASS | +1 | metadata 20/22→20/20 |
| `tests/fixtures/parity/prompt-injection.html` | 20 FAIL | 20 FAIL | +0 | metadata 15/22→15/20; integrity 15/20→20/20 |
| `tests/fixtures/parity/sr-only.html` | 57 PASS | 63 PASS | +6 | metadata 10/22→10/20; integrity 15/20→20/20 |
| `tests/fixtures/parity/vto-numeric-hidden.html` | 77 PASS | 83 PASS | +6 | metadata 20/22→20/20; integrity 15/20→20/20 |
| `tests/fixtures/realworld/ja-availability.html` | 70 PASS | 76 PASS | +6 | metadata 20/22→20/20; integrity 15/20→20/20 |
| `tests/fixtures/realworld/jpy-fullwidth-price.html` | 66 PASS | 76 PASS | +10 | metadata 20/22→20/20; integrity 15/20→20/20; parity 15/20→20/20 |
| `tests/fixtures/realworld/product-brand-provenance.html` | 70 PASS | 76 PASS | +6 | metadata 20/22→20/20; integrity 15/20→20/20 |
| `tests/fixtures/realworld/product-group.html` | 57 PASS | 76 PASS | +19 | type other→product; metadata 20/22→20/20; integrity 0/5→20/20; parity n/a→20/20 |
| `tests/fixtures/realworld/reference-price.html` | 62 PASS | 76 PASS | +14 | metadata 20/22→20/20; integrity 15/20→20/20; parity 10/20→20/20 |
| `tests/fixtures/realworld/ui-chrome.html` | 53 PASS | 76 PASS | +23 | metadata 20/22→20/20; integrity 15/20→20/20; parity 0/20→20/20 |
| `tests/fixtures/site/blog/2026/launch-notes.htm` | 98 PASS | 100 PASS | +2 | metadata 20/22→20/20 |
| `tests/fixtures/site/index.html` | 9 PASS | 9 PASS | +0 | metadata 5/22→5/20 |
| `tests/fixtures/site/products/tote.html` | 98 PASS | 100 PASS | +2 | metadata 20/22→20/20 |
| `tests/fixtures/site/promo/injected.html` | 20 FAIL | 20 FAIL | +0 | metadata 20/22→20/20 |
| `tests/fixtures/spa-page.html` | 15 PASS | 15 PASS | +0 | metadata 10/22→10/20 |

## [0.2.0] — 2026-12-05

Representation Parity becomes the core principle: every machine-facing layer
must state the same facts as the human-visible page (ADR-0004).

### Added
- **Representation Parity analyzer** (20 pts): extracts non-visible layers
  (inline-hidden/offscreen elements, `[hidden]`, `<noscript>`, `<template>`,
  prose comments, AI-named custom tags, prose `<script type>`, long `data-*`
  values, `aria-hidden`), JSON-LD, meta/OG and llms.txt notes, and compares
  heuristic facts (price+currency, availability, dates, quantities, brand,
  FAQ questions) with the visible page. Reports contradictions, machine-only
  claims and machine-only text ratio. Not applicable (budget removed) when
  no machine claim can be compared with the visible page.
- **Prompt-injection / manipulation detection** in non-visible layers, from a
  single tested pattern list (`src/data/injectionPatterns.ts`); severity
  `critical`.
- **Integrity gate** in the scorer: any injection finding caps the total at
  20 and sets `verdict: "FAIL"`; the text report opens with `INTEGRITY FAIL`
  (ADR-0004 addendum A).
- **Heuristic CSS-hidden detection**: simple selectors in inline `<style>` and
  up to 5 same-origin stylesheets (500 KB each, sharing the page timeout);
  `display:none`, `visibility:hidden`, sr-only clip pattern. No cascade.
- **Prose gate for hidden elements**: a hidden block of 8+ words that reads
  as data (over 40% numeric tokens, or under 60% plain words) is marked
  non-prose. It is skipped for claims and the machine-only ratio, still
  scanned for injection, and reported as one info line (ADR-0004
  addendum D). Fixes about 160 false "machine-only quantity" warnings on a
  virtual try-on payload.
- **Quantity extraction precision** (heuristic):
  - values with more than 3 decimal places are rejected;
  - single-letter `L`/`V` count only as a separate token in prose;
  - lowercase-then-uppercase unit spellings (`42mP`) are rejected, except
    `mAh` and `kW`;
  - a unit glued to its number is rejected when a neighboring token is also
    a glued number (a data run such as `23.4709L 29.3391V`).
- **Readable text report on noisy pages**: repeats of one finding id in one
  layer collapse into a single line with a count and up to 3 examples; each
  section prints at most 10 lines, most severe first, with a pointer to
  `--json` for the full list. `Finding.layer` is new in the JSON output.
- **Page-type detection** (`product` / `article` / `docs` / `category` /
  `other`) with type-specific rubrics (ADR-0006).
- **llms.txt conformance** to the llmstxt.org v2.1 spec, HTML soft-404
  detection, bounded link reachability; `llms-full.txt` presence (non-scoring).
- **AI access policy**: RFC 9309 robots.txt parser; per-agent verdicts for 15
  AI tokens verified from operator documentation (non-scoring).
- **Detection-only advisories** for a UCP business profile at
  `/.well-known/ucp` and for static WebMCP signals (ADR-0005).
- `docs/standards-landscape.md`: dated, sourced snapshot of the standards.
- CLI `--file` mode with `--url`, `--llms-txt`, `--robots-txt`,
  `--ucp-profile` for fully offline audits.
- `--max-bytes` (default 5 MB): oversized pages are refused, and a streamed
  body is aborted as soon as it passes the limit.
- **Polite fetching**: auxiliary requests (stylesheets, robots.txt,
  llms.txt, llms-full.txt, UCP, link checks) run one at a time with a pause
  before each (`--delay`, default 250 ms). A 429 with `Retry-After` of at
  most 10 s is retried once.
- `--user-agent <ua>`: send your own User-Agent, e.g. one your bot manager
  allowlists. The default stays honest:
  `semantic-integrity/0.2 (+https://github.com/rag-fish/semantic-integrity)`.
  There are no browser presets, by design.
- `--stdin`: audit HTML piped in (`curl -s <u> | semantic-integrity --stdin
  --url <u>`), offline like `--file`, capped by `--max-bytes`.
- **Blocked-page guidance**: after a 401/403/429 or a timeout, the CLI
  explains that the tool is for owner-authorized audits and lists
  options: `--file`, `--stdin`, a staging/origin URL, or allowlisting the
  runner in the site's bot management. README section "Authorized audits".
- **Edge-block advisory** (non-scoring): when the page fetch gets 403/429
  but robots.txt lets AI agents fetch the page, the error output adds:
  "robots.txt permits AI agents, but edge/bot protection may block them;
  verify AI crawler access in your WAF/bot manager."
- **Batch audits**:
  - `--file` takes several files and directories. Directories are walked
    only with `-r`; the walk uses `--include`/`--exclude` globs, skips
    `node_modules`/`.git`, follows no symlinks and stops at `--max-files`
    (1000).
  - `--base-url` maps file paths to URLs; site files are read once.
  - `--urls <file>` runs a live batch: same origin unless
    `--allow-cross-origin`, sequential with `--delay`, site resources once
    per origin, no more requests to an origin after a 429.
  - Output is a summary table with statistics, `--details`, or
    `--format jsonl` (page lines + summary).
  - Exit codes: 2 for usage/IO errors, 1 for a FAIL verdict or
    `--fail-under`, else 0.
- JSON `schemaVersion` (2.2.0) and `docs/json-output.md`.

### Changed
- Hidden elements no longer count as visible text for any analyzer.
- Adjacent block elements are separated by whitespace when reading text
  (`<p>a</p><p>b</p>` → `a b`, previously `ab`).
- `structured.product` → `structured.primary-entity`; integrity checks follow
  the page type.
- Text report gains Page type, Representation Parity, AI access policy and
  Standards advisories sections; heuristic findings are labeled.
- User agent is now `semantic-integrity/0.2`.
- Invalid option values (`--min-score`, `--max-bytes`, `--delay`,
  `--user-agent`) print a one-line usage error instead of a stack trace.
- Every usage error now exits 2. Commander's own errors, such as an
  unknown option, exited 1.
- Page-fetch errors name their cause (DNS, connection refused/reset,
  TLS/certificate, timeout, HTTP status, size) instead of "fetch failed".
- A page answering with HTTP 4xx/5xx is no longer audited (exit code 2);
  0.1 scored the error page itself.

### Score changes (vs 0.1.0, same input)
| Page | 0.1.0 | 0.2.0 | Why |
|---|---|---|---|
| `examples/good-page.html` | 98 | 98 | Parity 20/20 |
| `examples/bad-page.html` | 7 | 9 | classified `other`: Product-only integrity checks leave the budget; Parity not applicable |
| `tests/fixtures/article-page.html` | 72 | 98 | scored on the article rubric instead of the product one |
| `tests/fixtures/parity/injected-rich.html` | 98 | 20 (`FAIL`) | the good page plus a hidden directive to AI assistants; uncapped 98, capped by the integrity gate |
| `tests/fixtures/spa-page.html` | 12 | 15 | classified `other`; Parity not applicable |
| `tests/fixtures/parity/vto-numeric-hidden.html` | 68 | 77 | reproduces a live product page's hidden virtual try-on data: 166 false machine-only quantity warnings and a 571% ratio before the prose gate and the quantity precision fix; one info line after |

## [0.1.0] — 2026-06-04

Initial release: metadata, structured data, content and integrity analyzers;
llms.txt presence; client-rendering advisory.
