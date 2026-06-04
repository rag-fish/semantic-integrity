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
`fetchedAt` (ISO), and `llmsTxt` probe result. This is the boundary between the
network layer and the pure analysis core.

### ParsedPage
Normalized, network-free view of the HTML:
`title`, `metaDescription`, `canonicalUrl`, `robots`, `headings[]`,
`visibleText`, `jsonLd[]` (untyped until validated), `faqVisible`,
`renderingHint` (`{ likelyClientRendered, signals[] }` — a conservative
CSR/SPA heuristic).

### Finding
One observation: `id`, `category`, `severity` (`pass` | `warn` | `fail` | `info`),
`message`, optional `detail`.

### AnalyzerReport
Output of one analyzer: `category`, `findings[]`, `earned`, `possible`.

### LLMReadinessScore
`total` (0–100) plus `byCategory[]` breakdown.

### AuditResult
The public result: `url`, `finalUrl`, `fetchedAt`, `score`, `findings[]`,
`advisories[]` (non-scoring notices about measurement limitations, e.g. a
likely client-rendered page).

## JSON-LD normalization

schema.org JSON-LD in the wild is loosely typed. `src/schema/jsonld.ts`
normalizes it:
- `flattenNodes` expands top-level arrays and `@graph` containers into a flat
  node list.
- `typesOf` / `hasType` / `findByType` read `@type` whether it is a string or
  an array (case-insensitive).
- `productNodeSchema` (Zod) validates the minimal `Product` shape we rely on.
