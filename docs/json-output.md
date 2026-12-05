# JSON output (`--json`)

`schemaVersion`: **2.2.0**. The major version changes on breaking changes
(removed or renamed fields, changed meaning); the minor version changes on
additions. Types are defined in `src/types.ts` (`AuditResult`).

0.1.x output had no `schemaVersion` field; treat its absence as version 1.

## Top level

| Field | Type | Notes |
|---|---|---|
| `schemaVersion` | `"2.2.0"` | |
| `verdict` | `"PASS"` \| `"FAIL"` | `FAIL` when the integrity gate fired (manipulation found). `PASS` only means it did not; it is not a quality rating. |
| `url` | string | URL as requested |
| `finalUrl` | string | URL after redirects |
| `fetchedAt` | string | ISO-8601 |
| `pageType` | `{ type, signals[], heuristic: true }` | `type`: `product` \| `article` \| `docs` \| `category` \| `other` |
| `score` | `{ total, uncappedTotal, gate, byCategory[] }` | `total` is after the gate; `gate` is `null` or `{ reason: "injection", cap: 20, findingIds[] }`; `byCategory[]`: `{ category, earned, possible }`, `possible` may vary by page type |
| `findings` | `Finding[]` | scoring findings: metadata, structured-data, content, integrity, parity |
| `advisories` | string[] | measurement-limit notices (e.g. client-rendered page) |
| `parity` | `{ layers: { kind, where, words, nonProse? }[] }` | non-visible layers that were found. `kind` adds `css-hidden` and `sr-only` in 2.1.0 (heuristic CSS detection); their `where` ends with `[css <selector>, heuristic]`. `nonProse: true` (2.2.0) marks a hidden block set aside as data by the prose gate |
| `aiAccess` | `AiAccessReport` | non-scoring, see below |
| `standards` | `Finding[]` | non-scoring: llms.txt conformance, UCP, WebMCP |

## When the page cannot be audited

There is no JSON document in that case. Exit code 2; nothing is written to
stdout. stderr carries the error naming its cause, the blocked-page guidance
after 401/403/429 or a timeout, and the non-scoring edge-block advisory
after 403/429 when robots.txt invites AI agents. Library callers get the
same information from `FetchError` (`kind`, `status`, `advisories`).

## Finding

| Field | Type | Notes |
|---|---|---|
| `id` | string | stable, e.g. `parity.contradiction.price` |
| `category` | `metadata` \| `structured-data` \| `content` \| `integrity` \| `parity` \| `ai-access` \| `standards` | |
| `severity` | `pass` \| `warn` \| `fail` \| `info` \| `critical` | `critical` = manipulation / prompt injection |
| `message` | string | |
| `detail` | string? | value found, mismatch, locator |
| `heuristic` | boolean? | `true` when the verdict rests on a heuristic |
| `layer` | string? | (2.2.0) the machine layer a parity finding is about, e.g. `json-ld Offer`; `detail` then starts with `<layer>: ` |

The JSON output lists every finding. The text report collapses repeats of
the same `id` in the same `layer` into one line (count + 3 examples) and
prints at most 10 lines per section.

## AiAccessReport

| Field | Type | Notes |
|---|---|---|
| `robotsStatus` | `ok` \| `not-found` \| `unreachable` \| `not-checked` | 4xx → `not-found` (all allowed); 5xx/network error → `unreachable` (all disallowed), per RFC 9309 |
| `agents[]` | `{ token, operator, purpose, robotsCompliance, pageAllowed, matchedGroup }` | `purpose`: `training` \| `search` \| `user-triggered` \| `dataset` \| `training-control`; `robotsCompliance`: `honored` \| `may-ignore` \| `not-stated` \| `control-token` |
| `findings[]` | `Finding[]` | category `ai-access` |

## Parity finding ids

| id | severity | meaning |
|---|---|---|
| `parity.contradiction.price` / `.availability` | fail | a machine layer states a different value than the visible page, or meta and JSON-LD disagree |
| `parity.machine-only.<price\|quantity\|date\|availability\|brand\|faq>` | warn | a claim appears only in a machine layer |
| `parity.not-shown.<availability\|date>` | info | a structured value commonly left off the visible page; not penalized |
| `parity.injection.<pattern-id>` | critical | manipulation pattern in a machine layer (see `src/data/injectionPatterns.ts`) |
| `parity.consistency`, `parity.support`, `parity.hidden-ratio` | pass/warn/fail/info | scoring checks |
| `parity.non-prose` | info | hidden block(s) that read as data, not prose; excluded from claims and the ratio (heuristic, unscored) |
| `parity.not-applicable` | info | no comparable machine claim; the parity entry in `score.byCategory` has `possible: 0` (ratio finding then says "not scored") |

## Changes in 2.2.0

- `parity.layers[].nonProse` and finding `parity.non-prose` (prose gate,
  ADR-0004 addendum D).
- `Finding.layer` on parity contradiction, machine-only, not-shown and
  injection findings.

## Changes in 2.1.0

- Added `verdict`, `score.uncappedTotal`, `score.gate` (integrity gate,
  ADR-0004 addendum A).
- Layer kinds `css-hidden` and `sr-only` (ADR-0004 addendum C).
- Parity can be not applicable (`possible: 0`, finding `parity.not-applicable`,
  ADR-0004 addendum B); the former info-level `parity.consistency` "nothing to
  compare" finding is gone.
- Removed the `parity.injection-zeroed` finding: the Parity analyzer no
  longer zeroes itself; the scorer's gate caps the total instead. (2.0.0
  appeared only on the unreleased 0.2.0 branch.)

## Breaking changes from 0.1 (schema 1)

- `structured.product` is now `structured.primary-entity` (its expected type
  follows the page type).
- `score.byCategory` gains `parity`; integrity `possible` depends on page type.
- `Severity` gains `critical`; `Category` gains `parity`, `ai-access`,
  `standards`.
- New top-level fields: `schemaVersion`, `pageType`, `parity`, `aiAccess`,
  `standards`.
