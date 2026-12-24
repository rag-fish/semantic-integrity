# JSON output (`--json`)

`schemaVersion`: **2.4.0**. The major version changes on breaking changes
(removed or renamed fields, changed meaning); the minor version changes on
additions. Types are defined in `src/types.ts` (`AuditResult`).

0.1.x output had no `schemaVersion` field; treat its absence as version 1.

Parsing the output returns the page's text exactly, control characters
included. In the document itself C0, DEL, C1, U+2028/2029 and bidirectional
overrides are always escaped (`\uXXXX`, or a short form such as `\n`), so
printing it to a terminal is safe. The text report shows `\uXXXX` too, and
prints tabs and line breaks in page text as a space.

## Top level

| Field | Type | Notes |
|---|---|---|
| `schemaVersion` | `"2.4.0"` | |
| `verdict` | `"PASS"` \| `"FAIL"` | `FAIL` when the integrity gate fired (manipulation found). `PASS` only means it did not; it is not a quality rating. |
| `url` | string | URL as requested |
| `finalUrl` | string | URL after redirects |
| `fetchedAt` | string | ISO-8601 |
| `pageType` | `{ type, signals[], heuristic: true }` | `type`: `product` \| `article` \| `docs` \| `category` \| `other` |
| `score` | `{ total, uncappedTotal, gate, byCategory[] }` | `total` is after the gate; `gate` is `null` or `{ reason: "injection", cap: 20, findingIds[] }`; `byCategory[]`: `{ category, earned, possible }`, `possible` may vary by page type |
| `findings` | `Finding[]` | scoring findings: metadata, structured-data, content, integrity, parity |
| `advisories` | string[] | measurement-limit notices (e.g. client-rendered page) |
| `parity` | `{ layers: { kind, where, words, nonProse?, uiChrome? }[] }` | non-visible layers that were found. `kind` adds `css-hidden` and `sr-only` in 2.1.0 (heuristic CSS detection); their `where` ends with `[css <selector>, heuristic]`. `nonProse: true` (2.2.0) marks a hidden block set aside as data by the prose gate; `uiChrome: true` (2.3.0) marks hidden navigation/shopping UI and `<template>` blocks |
| `aiAccess` | `AiAccessReport` | non-scoring, see below |
| `standards` | `Finding[]` | non-scoring: llms.txt conformance, UCP, WebMCP |

## When the page cannot be audited

There is no JSON document in that case. Exit code 2; nothing is written to
stdout. stderr carries the error naming its cause, the blocked-page guidance
after 401/403/429 or a timeout, and the non-scoring edge-block advisory
after 403/429 when robots.txt invites AI agents. Library callers get the
same information from `FetchError` (`kind`, `status`, `advisories`), or a
`PageLimitError`: `kind` is `"too-deep"` when the HTML nests more than 512
elements deep (ADR-0008), or `"too-many-copies"` when its unclosed tags make the
parser copy more than 1,000,000 characters of markup (ADR-0009).

## Batch output (`--format jsonl`)

One JSON object per line, written as each page is audited, then one summary
line. Every object has a `type`:

| `type` | Fields |
|---|---|
| `page` | `source` (file path or URL as listed), `urlSource` (2.3.0: `url` for a listed URL, `base-url` for a `--base-url` mapping, `canonical` for the page's own `<link rel="canonical">`), then every `AuditResult` field above |
| `error` | `source`, `schemaVersion`, `error: { kind, message, advisories[], blocked? }`. `kind` is a fetch error kind (`dns`, `http-status`, `timeout`, …), `io` (unreadable file), `too-large`, `too-deep` (2.4.0: the HTML nests more than 512 elements deep), `too-many-copies` (2.4.0: unclosed tags make the parser copy more than 1,000,000 characters of markup), or `skipped` (not requested: the origin answered 429 earlier; or, in a file batch, no URL: no `--base-url` and no absolute canonical). `blocked` marks 401/403/429, timeouts and skips. |
| `summary` | `schemaVersion`, `pages`, `audited`, `pass`, `fail`, `errors`, `blocked`, `advisories[]`, `failUnder` (number or null), `belowFailUnder`, `scores` (`{ min, median, mean, max }` or null), `distribution[]` (`{ range, pages }` for 0–19 … 80–100), `topFindings[]` (`{ id, pages }`: warn/fail/critical ids by the number of pages they appear on, top 5), `origins[]` (2.3.0: `{ origin, pages }`, audited pages per origin of their URL, most first) |

Exit codes match the text format: `2` if any line is an `error`, else `1` if
any page has `verdict: "FAIL"` or a score under `--fail-under`, else `0`.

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
| `parity.not-shown.price` | info | (0.2.1) a price that is not the visible current price while another price in the same layer is (variants, low/high) |
| `parity.ui-chrome` | info | (2.3.0) hidden UI chrome excluded from the machine-only ratio (heuristic, unscored) |
| `parity.ui-chrome.<kind>` | info | (2.3.0) a fact inside hidden UI chrome; never a warning or contradiction |
| `parity.reference-price` | info | (0.2.1) a machine price equal to a struck-through / "was" / compare-at price on the page |
| `parity.injection.<pattern-id>` | critical | manipulation pattern in a machine layer (see `src/data/injectionPatterns.ts`) |
| `parity.consistency`, `parity.support`, `parity.hidden-ratio` | pass/warn/fail/info | scoring checks |
| `parity.non-prose` | info | hidden block(s) that read as data, not prose; excluded from claims and the ratio (heuristic, unscored) |
| `parity.not-applicable` | info | no comparable machine claim; the parity entry in `score.byCategory` has `possible: 0` (ratio finding then says "not scored") |

## Changes in 2.4.0 (0.2.2)

- Batch JSONL: `error.kind` can be `too-deep` (ADR-0008) or `too-many-copies` (ADR-0009).

## Changes in 2.3.0 (0.2.1)

- Batch JSONL: `page` lines carry `urlSource`; the `summary` line carries
  `origins[]`. An `error` line of kind `skipped` can also mean a file
  without a URL.

- Offline audits (`--file`, `--stdin`): a site file that was not supplied is
  "not checked". `metadata.llmstxt` is then `info` and its 2 points leave
  `possible`. The standards finding `standards.offline-not-checked` lists
  what was not checked. Live audits are unchanged.

- `parity.layers[].uiChrome`, findings `parity.ui-chrome`,
  `parity.ui-chrome.<kind>`, `parity.reference-price`, and
  `parity.not-shown.price` (ADR-0004 addenda E and F).

## Changes in 2.2.0

- `parity.layers[].nonProse` and finding `parity.non-prose` (prose gate,
  ADR-0004 addendum D).
- `Finding.layer` on parity contradiction, machine-only, not-shown and
  injection findings.
- Batch output: `--format jsonl` with `page`, `error` and `summary` lines.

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
