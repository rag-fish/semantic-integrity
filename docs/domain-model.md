# Domain Model

```mermaid
flowchart LR
    TargetUrl --> PageSnapshot --> ParsedPage --> AnalyzerReport --> LLMReadinessScore
```

## Types (see `src/types.ts`)

### TargetUrl
A validated `URL` (http/https only). Produced by `validateUrl`.

### PageSnapshot
Raw network result: `requestedUrl`, `finalUrl`, `statusCode`, `html`,
`fetchedAt` (ISO), `llmsTxt` (presence + body; `checked: false` offline
when not supplied), `offline` (local HTML), and the optional site
resources `llmsFullTxt`, `llmsLinkChecks`, `robotsTxt`, `ucpProfile`
(`FetchedResource`: `url`, optional `statusCode` and `body`; a missing
`statusCode` means a network error or timeout). This is the boundary between
the network layer and the pure analysis core.

### ParsedPage
Normalized, network-free view of the HTML:
`title`, `metaDescription`, `canonicalUrl`, `robots`, `headings[]`,
`visibleText` (hidden elements excluded), `hiddenBlocks[]`
(`{ kind, text, where }`), `unseenTexts[]` (`{ where, text }`) and `shownText`
(both for the injection scan only, ADR-0007), `meta` (lowercased name/property → content; first tag wins),
`jsonLd[]` (untyped until validated), `faqVisible`, `renderingHint`
(`{ likelyClientRendered, signals[] }` — a conservative CSR/SPA heuristic),
`webMcp` (static WebMCP signals).

### Finding
One observation: `id`, `category`, `severity` (`pass` | `warn` | `fail` |
`info` | `critical`), `message`, optional `detail`, optional `heuristic`.

### AnalyzerReport
Output of one analyzer: `category`, `findings[]`, `earned`, `possible`.

### LLMReadinessScore
`total` (0–100) plus `byCategory[]` breakdown.

### AuditResult
The public result (`schemaVersion` 2.0.0, see `docs/json-output.md`): `url`,
`finalUrl`, `fetchedAt`, `pageType`, `score`, `findings[]`, `advisories[]`
(non-scoring notices about measurement limitations, e.g. a likely
client-rendered page), `parity` (`layers[]`), `aiAccess`, `standards[]`.

## JSON-LD normalization

schema.org JSON-LD in the wild is loosely typed. `src/schema/jsonld.ts`
normalizes it:
- `flattenNodes` expands top-level arrays and `@graph` containers into a flat
  node list.
- `typesOf` / `hasType` / `findByType` read `@type` whether it is a string or
  an array (case-insensitive).
- `primaryProduct` picks the page's main product: a `ProductGroup` with its
  variants (`hasVariant`, or top-level Products with `isVariantOf`), else
  the first `Product`. `productOffers` and `productProperty` read offers,
  brand and description across the group and its variants.

## Representation Parity concepts (ADR-0004)

### Layer
One channel through which the page states facts. Each layer has a `kind`:

| Kind | Audience | Source |
|---|---|---|
| `visible` | people | `<title>` + body text, hidden elements excluded |
| `json-ld` | machines | JSON-LD nodes |
| `meta` | machines | `<meta name/property>` (description, `og:*`, `product:*`) |
| `hidden` | machines | inline-hidden or offscreen elements, `[hidden]` |
| `css-hidden` | machines | hidden by a simple CSS rule (heuristic) |
| `sr-only` | screen-reader users | CSS clip pattern (heuristic); not counted in the machine-only ratio |
| `noscript`, `template`, `comment` | machines | non-rendered markup |
| `custom-tag` | machines | AI-named custom elements (e.g. `<llm-summary>`) |
| `script-text` | machines | prose in non-executable `<script type="text/…">` |
| `data-attribute` | machines | long prose values of `data-*` attributes |
| `aria-hidden` | people (not assistive tech) | scanned for manipulation only; not machine-only |
| `llms-txt` | machines | `llms.txt` link notes for this URL |

A `hidden`, `offscreen`, `css-hidden` or `sr-only` block of 8 or more words
that does not read as prose is flagged `nonProse` (heuristic, ADR-0004
addendum D). It is scanned for injection only.

Every `<template>`, and hidden navigation or shopping UI (menus, cart,
dialogs, variant pickers), is flagged `uiChrome` (heuristic, ADR-0004
addendum F). It is left out of the machine-only ratio, its facts are info
only, and it is still scanned for injection.

### Fact
A heuristic observation extracted from one layer: `price` (amount +
currency), `availability`, `date` (normalized `YYYY-MM-DD`), `quantity`
(number + unit), or a `name`/`brand` read from JSON-LD. Each fact keeps its
raw text so a finding can quote it.

### Parity finding
A contradiction between two layers, a machine-only claim, a machine-only text
ratio, or a manipulation pattern. These are scored by the Parity analyzer.

### PageType (ADR-0006)
`product` | `article` | `docs` | `category` | `other`, plus the signals that
decided it. Analyzers swap type-specific checks based on it.

### Non-scoring reports (ADR-0005)
- **AI access policy:** robots.txt rules evaluated per verified AI agent token
  (training / search / user-triggered / dataset / training-control).
- **Standards advisories:** llms.txt conformance, UCP profile, WebMCP signals.
