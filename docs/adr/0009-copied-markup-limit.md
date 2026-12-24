# ADR-0009: Pages that make the parser copy too much markup are not audited

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

An 11 KB page can use 4 GB of memory, and the nesting limit
([ADR-0008](0008-nesting-depth-limit.md)) does not stop it:

```html
<p><b a0><b a1>…<b a499> <p>x<p>x<p>x…
```

HTML says that a formatting tag (`<b>`, `<font>`, `<a>`, …) left open when its
paragraph ends is opened again in the next one. parse5, the parser under
cheerio, does so by creating a copy of the element with all its attributes. A
page with 500 unclosed tags and 2,000 paragraphs becomes 1,000,000 elements,
only 503 deep.

Measured with the built CLI on main at 64ea639:

| Page | Size | Elements after parsing | Result on main |
|---|---|---|---|
| 500 unclosed `<b>`, 2,000 `<p>` | 11 KB | 1,002,504 | 12 s, 4.0 GB |
| 500 unclosed `<b>`, 12,000 `<p>` | 51 KB | about 6 million | stopped after 55 s at 7.8 GB |
| 10 unclosed `<b>` with 500 attributes, 5,000 `<p>` | 40 KB | 55,014 | 23 s, 5.8 GB |
| 1 unclosed `<b>` with a 100 KB attribute, 5,000 `<p>`, in a `<template>` | 120 KB | 10,007 | out of memory at 8.3 GB |

The test machine let Node use 8.6 GB. With a 2 GB heap, a batch of three pages
with one such page (23 KB) crashed with exit code 134 and printed nothing, so
the results of the two good pages were lost too.

## Why not a limit on the number of elements

That was the starting idea, and the measurements rule it out. The last two pages
in the table have 55,014 and 10,007 elements. A normal Japanese Wikipedia article
has 30,998. A limit low enough to stop the attack would refuse the article,
because the memory goes into copied attributes, not only into elements.

What separates the two is copying. The article has no copies at all.

## Decision

**1. The limit is 1,000,000 characters of copied markup per page.** Each copy
the parser makes counts as the length of its tag: the tag name, plus every
attribute name and value. Tags written in the page count nothing, however many
there are. It is a constant, not an option.

**2. It is enforced while parsing**, in `loadHtml`, next to the nesting limit.
parse5 passes a copy the same attribute list object as the original tag, so the
tree adapter's `createElement` can recognize a copy exactly. This needs no new
dependency. It relies on parse5 internals, so a test must fail if a parse5
update changes this.

**3. One budget covers the page and its `<noscript>` and `<template>`
contents**, which are parsed again separately. With a budget for each, a 5 MB
page of many small `<noscript>` blocks still ran past 55 s. The injection scan (ADR-0007)
has one more, for all it parses itself: `srcdoc` attributes and `<noscript>`. The canonical and
stylesheet lookups parse the whole page again and each start from zero. The
charset lookup only stops looking for `<meta>`, as in ADR-0008.

**4. The outcome is "could not be audited"**, the same as for the nesting limit:

| Where | What appears |
|---|---|
| One page, text or `--json` | stdout is empty; stderr has `Error: the page could not be audited: its unclosed tags make the parser copy more than 1,000,000 characters of markup` |
| Batch, text | verdict `ERROR`, no score, `too-many-copies: …` as the reason; the other pages are still audited |
| Batch, JSONL | an `error` line with `error.kind: "too-many-copies"`, not marked `blocked` |
| Exit code | `2`, unchanged |
| Library | `PageLimitError` with `kind: "too-many-copies"` |

The new `kind` is an addition. `schemaVersion` stays 2.4.0 if this ships in
0.2.2 together with `too-deep`, and becomes 2.5.0 if it ships later.

## Why 1,000,000

**It stops the attacks early.** With the built CLI, every page in the first table
is refused in under 1 s, using at most 341 MB.

**Pages just under it stay affordable, except inside nested `<template>`s**
(measured with the prototype; the 46 s row with the built CLI):

| Page | Size | Time | Memory |
|---|---|---|---|
| Just under the limit | 103 KB | 3.5 s | 1.1 GB |
| The same, filled up to 5 MB with ordinary elements | 5 MB | 10.5 s | 2.3 GB |
| The first page's markup inside 18 nested `<template>`s | 104 KB | 19 s | 3.3 GB |
| 480 unclosed `<b>` and 250 `<p>` inside 18 nested `<template>`s (slowest found) | 4.5 KB | 46 s | 1.2 GB with a 2 GB heap |
| For comparison: 5 MB of `<p>x`, no copies | 5 MB | 16 s | 3.9 GB |

Node uses more memory when more is free. The 5 MB and 104 KB `<template>` pages also
finished with a 2 GB heap.

**Real pages are far below it.**

- 8 full public pages had **no copies**: two Japanese Wikipedia articles (up to
  4.3 MB), digital.go.jp, caa.go.jp, a SourceForge and a RubyGems listing, and
  two Node.js API pages (up to 416,446 elements).
- 1,797 pages from three Common Crawl archives (2024 to 2026) had at most 90
  copies and **2,620 characters**. 77 of them had any. 163 looked like shop pages
  (cart or product markup); their most was 954 characters. 29 of those looked
  like product listings, with at most 653.
- Two Rakuten Ichiba pages (up to 1,782 elements) and two listing pages of a
  practice bookshop had none.
- 299 test files from two open-source scraping packages had at most 8 copies,
  208 characters. 291 of them are short breadcrumb fragments, not whole pages.
- A sloppy but honest page has room: 5 `<font>` tags with 3 attributes each,
  never closed, before 5,000 paragraphs, comes to 675,000.

**Not measured:** Amazon Japan and Uniqlo refused the request, and we did not work
around that. The largest crawled shop page was 1.4 MB. A bigger listing is not at
risk for its size, because written tags do not count. It would need formatting
tags that stay open across thousands of blocks.

**Effect on normal pages:** the JSON output for 1,804 of the pages above (the
Common Crawl and shop pages) is identical before and after. The added time is
not measurable on the 4.3 MB article (158 ms either way). The worst case, 5 MB
of `<b>x</b>`, parses in 0.83 s instead of 0.66 s.

## What it covers

| Shape from the open list | Status |
|---|---|
| Unclosed formatting tags copied into later blocks, in the page, `<noscript>` or `<template>` | covered |
| The same with many or very long attributes | covered |
| Many attributes on one element (50,000: 6.8 s) | **not covered**: nothing is copied |
| Large pages without copies (5 MB: up to 3.9 GB when memory is free) | not covered: bounded by `--max-bytes` |
| Markup inside nested `<template>`s, parsed again at each level | **not covered**, except that copies in it are limited. This is the most serious shape left: 4.5 KB took 46 s, about as long as before this limit |
| Unclosed CSS comments, nested `@media`, many prices, many stylesheet links | not covered: not HTML parsing |

## Alternatives

- **Limit the number of elements.** Rejected above.
- **Limit the number of copies.** Simpler to explain, but one unclosed tag with
  a 100 KB attribute did its damage with 5,000 copies, a number that the
  `<font>` page above exceeds five times over.
- **Limit copies relative to page size.** A page could buy a larger allowance
  with padding, and small honest pages would be the first refused.
- **A higher limit.** Less risk of refusing a sloppy page, but more memory. With
  500 unclosed tags, copies alone took 1.1 GB for 500,000 elements and 0.5 GB for
  125,000.
- **Run the audit in a separate process with a memory limit.** Covers every
  shape, but the result would depend on the machine, and the library function
  `auditSnapshot()` could not stay synchronous.
- **Ignore the copies and audit the rest.** The audited tree would no longer be
  what the HTML standard describes, and text could land in the wrong place.

## Approved by the owner

1. Counting copied markup instead of elements.
2. The limit of 1,000,000 characters.
3. The new JSON `kind`, `too-many-copies`.

Times are single runs on a 4-core cloud container with 15 GB of memory, Node
22.24, cheerio 1.2.0 and parse5 7.3.0; some ran side by side. They show growth,
not exact cost.
