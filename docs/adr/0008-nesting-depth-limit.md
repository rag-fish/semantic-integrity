# ADR-0008: Pages nested too deeply are not audited

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

A 500 KB page of 100,000 unclosed `<div>` tags hangs the audit. The time goes
into parse5, the HTML parser under cheerio. For each start tag it searches the
stack of open elements, so its cost grows with the square of the nesting depth:

| Nested `<div>` | Page size | `cheerio.load` alone |
|---|---|---|
| 1,000 | 5 KB | 0.01 s |
| 10,000 | 50 KB | 0.5 s |
| 20,000 | 100 KB | 2.6 s |
| 40,000 | 200 KB | 13.7 s |
| 100,000 | 500 KB | whole audit stopped after 60 s |

`--max-bytes` (5 MB) does not help, because the page is small. A check on the
finished DOM comes too late. The same markup inside `<noscript>` also ran past
60 s, because its contents are parsed separately. A related shape, 6,000
unclosed `<template>` tags (60 KB), overflows the stack: the CLI prints "Maximum
call stack size exceeded", and a batch reports it as `io` (files) or `network`
(URLs), which is wrong.

Page content is hostile ([SECURITY.md](../SECURITY.md)), so a page may do this
on purpose to stop a CI job or to avoid a FAIL.

## Decision

**1. The limit is 512 open elements**, counting `<html>` and `<body>`. It is a
constant, not an option. A page that goes over it is not audited.

**2. It is enforced while parsing.** parse5 calls an optional tree-adapter hook
whenever an element is pushed onto or popped from its stack of open elements.
We count there and throw at the 513th, before the cost builds up. In a
prototype the 100,000-`<div>` page was refused in under 0.01 s, and the hook
added no measurable time to a page of 400,000 flat elements.

Every place that parses page HTML goes through one function with this limit:
the audit, the canonical and stylesheet lookups, the charset lookup, and the
re-parse of `<noscript>` and `<template>` contents. The re-parse counts from
zero. The charset lookup is the exception to refusing: it reads undecoded bytes,
and in ISO-2022-JP ordinary kanji look like unclosed tags. There the limit only
ends the search for `<meta>`, and the decoded page is checked instead.

**3. The outcome is "could not be audited"**, as for a page over the size
limit. It is neither PASS nor FAIL, and it has no score or findings:
the page was not read, so nothing can be claimed about it (PRODUCT.md,
principle 4).

| Where | What appears |
|---|---|
| One page, text or `--json` | stdout is empty; stderr has `Error: the page could not be audited: its HTML nests more than 512 elements deep` |
| Batch, text | verdict `ERROR`, no score, `too-deep: …` as the reason; counted under "could not be audited" |
| Batch, JSONL | an `error` line with `error.kind: "too-deep"`, not marked `blocked` |
| Exit code | `2`, which already means "could not be audited" and takes priority over `1` |
| Library | `audit()` and `auditSnapshot()` throw an exported `PageLimitError` with `kind: "too-deep"` |

No exit code changes. The new `kind` is an addition, so the JSON
`schemaVersion` goes from 2.3.0 to 2.4.0. The other pages of a batch are still
audited.

A page can trigger this on purpose, but it gains no PASS: the run exits 2, and
the kind tells a CI job that the page itself is the cause, so a retry will not
help.

## Why 512

- **Browsers stop there too.** The Chromium 159 used for this ADR never built
  a tree deeper than 513 elements from 5,000 nested `<div>` or `<span>` tags;
  it attached the rest as siblings. A deeper page has a different structure in
  Chromium than in parse5, so an audit of it would describe a tree Chromium
  does not build.
- **Real pages are far below it.** The deepest of 21 public pages measured with
  the prototype hook was 36 (a GitHub repository page); Japanese Wikipedia
  articles of up to 2.3 MB reached 25. In a
  [December 2026 survey of about 276,000 sites](https://www.corewebvitals.io/state-of-cwv/explorer/metrics.dom.max_depth/all),
  4.6% had a depth of 32 or more; it gives no maximum. We found no page
  between 36 and 512, but the sample is small.
- **It bounds the worst case.** Cost is now at most depth × page size. The
  slowest 5 MB inputs we tried, parser only:

| Depth | Slowest parse of 5 MB |
|---|---|
| 1 | 1.1 s |
| **512** | **5.4 s** |
| 1,000 | 8.9 s |
| 2,000 | 16.2 s |
| 5,000 | over 24 s |

An audit parses a page more than once. The slowest 5 MB file at depth 511 took
23 s end to end, against 8 s for a flat 5 MB file.

## Approved by the owner

1. The limit of 512 and the outcome above, including the new JSON `kind`.
2. **A direct dependency on `parse5-htmlparser2-tree-adapter`** (`^7.1.0`,
   MIT). It is the adapter that the hook extends. cheerio already installs it,
   so no new package is downloaded, but importing it means listing it in
   `package.json`. It must stay on the version cheerio uses.

## What it does not cover

| Shape | Status |
|---|---|
| Deep nesting, in the page or in `<noscript>` | covered |
| Unclosed `<template>` tags that overflow the stack | covered |
| Unclosed formatting tags (`<b a=1><b a=2>…`) that every later `<p>` copies | covered since by [ADR-0009](0009-copied-markup-limit.md); before it, 52 KB took 15 s and 7.7 GB of memory in the parser |
| Many attributes on one element | not covered: 50,000 took 6.8 s |
| Unclosed CSS comments, nested `@media`, many prices, many stylesheet links | not covered: not HTML parsing |

The formatting-tag shape is the most serious one left. The same hook could
also cap the number of elements, but that limit needs its own measurements, so
it is left for a separate decision.

## Alternatives

- **Scan the source before parsing.** Needs no dependency, but cannot count
  depth without reimplementing HTML's implied end tags. 600 `<li>` or `<p>` tags
  without end tags are valid and flat, and would be refused.
- **Take the adapter from a cheerio object** (`$.root().options.treeAdapter`).
  Works today without a dependency, but relies on an undocumented side effect.
- **Run the audit in a worker with a time limit.** Covers every slow shape, but
  the same page could pass on a fast machine and fail on a slow one, and
  `auditSnapshot()` would no longer be synchronous.
- **Cut the page off at 512 and audit the rest.** Hides content from the
  injection scan, which is what an attacker wants.
- **Report FAIL.** Accuses a page of manipulation when all we know is its shape.
- **A higher limit, such as 5,000.** Keeps the current tests, but allows much
  slower pages and trees that Chromium does not build.

## Consequences

- Some pages that are audited today will be refused: 100,000 nested `<span>`
  tags currently finish in about 4 s.
- Tests from PRs 9 and 12 that audit 3,000 to 5,000 nested elements must change: they
  will use depths within the limit, or expect the error.
- Any later code that parses page HTML, such as an iframe's `srcdoc`, must use
  the same function.
- The error must keep its kind on every path. Today the fetch layer would
  rename it `network`, and the file batch `io`.

Times are single runs on a cloud container with Node 22.24, cheerio 1.2.0 and
parse5 7.3.0. They show growth, not exact cost.
