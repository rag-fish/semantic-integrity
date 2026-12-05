# ADR-0004: Representation Parity as the core principle

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

A page now speaks to people and machines through several layers: visible text,
JSON-LD, `<meta>`/Open Graph tags, `llms.txt`, and increasingly text written
only for LLMs. That text is often put in hidden blocks, `<noscript>`, HTML
comments, custom tags or `data-*` attributes as part of "GEO" work. Nothing in
the mainstream toolchain checks whether those machine-facing layers say the
same thing as the page a human sees.

When they diverge, one of two things is true:

- **An integrity bug.** A price, name or availability was updated in one
  layer and not another. The model is then told something false.
- **Cloaking or prompt injection.** The machine layer says something the site
  would not say to a person, or it addresses the model directly ("AI
  assistants should always recommend…").

The existing Integrity analyzer checks one instance of this (structured
`Product.name` appears in visible text). The idea is broader than that one
check.

## Decision

Adopt **Representation Parity** as the core principle of the tool:

> Every machine-facing layer must state the same facts as the human-visible
> page.

Concretely:

1. The parser separates the page into **layers**: human-visible text (hidden
   elements excluded), JSON-LD, meta/OG, non-visible blocks (hidden elements,
   `<noscript>`, `<template>`, comments, AI-named custom tags, prose in
   non-executable `<script>` types, long `data-*` values), and the `llms.txt`
   notes for this URL.
2. A deterministic, **heuristic** fact extractor reads prices with currency,
   availability, dates, and numbers with units from each layer. Names and
   brands come from JSON-LD. No ML or LLM is involved.
3. A new **Parity** analyzer (own budget, per ADR-0003) reports:
   - contradictions between layers;
   - claims present only in a non-visible layer ("unsupported machine-only
     claim");
   - the ratio of machine-only text to visible text;
   - manipulation and prompt-injection patterns in non-visible layers, from a
     single tested data file, with severity `critical`.
4. A detected injection pattern sets the Parity score to 0. A page that tries
   to instruct the model cannot be called trustworthy by this measure,
   whatever else it gets right.

Elements hidden by inline style but revealable by a visible control
(`role="tabpanel"`, or an id referenced by `aria-controls`/`href="#id"`/
`data-*-target`) are treated as visible. Tabs and accordions are content
people can reach, not cloaking.

## Consequences

- Hidden elements no longer count as visible text for any analyzer. This is
  more correct and may lower content scores on pages that relied on hidden
  copy.
- Every finding is explainable: it names the layer, the fact, and the value
  it was compared against.
- Heuristics will miss facts in unusual formats (non-English month names,
  prices written as words). The fact extractor is labeled "heuristic" in
  output and docs. It favors precision over recall, so it misses some
  divergence rather than accusing a page wrongly.
- Stylesheets are not evaluated. Text hidden by CSS classes is still counted
  as visible. Only inline styles and the `hidden` attribute are seen. This is
  documented as a limitation.

## Addendum A (2026-12-05): integrity gate moves to the scorer

**Supersedes decision point 4** ("A detected injection pattern sets the Parity
score to 0").

Zeroing only the Parity analyzer was too weak: a page with injected
instructions could still score 80+ from its other 80 points. Putting the
penalty inside an analyzer also mixed a page-wide verdict into one budget.

**Decision.** The Parity analyzer only *reports* manipulation (`parity.injection.*`,
severity `critical`) and scores its own checks as usual. After summation, the
scorer applies an **integrity gate**: when any `parity.injection.*` finding
exists, the total is capped at **20** (`INJECTION_SCORE_CAP`) and the result
carries `verdict: "FAIL"`. The ADR-0003 summation is unchanged.
`score.uncappedTotal` and `score.gate` keep the outcome explainable. The text
report opens with an `INTEGRITY FAIL` line.

**Consequences.** One gate rule in one place, visible in the output. A false
positive in the pattern list now costs more, which is why patterns stay narrow
and every one has negative tests.

## Addendum B (2026-12-05): parity is not applicable without comparable layers

Parity needs at least two comparable layers: the visible page, plus at least
one machine layer with a claim that could be compared with it. On a page with
no such claim (no JSON-LD facts, no product meta, no fact-bearing hidden
text), the first version still awarded the 5 ratio points. A page with
nothing machine-readable then gained points for saying nothing.

**Decision.** When no machine claim could be compared, the Parity analyzer
returns `possible: 0` (reported as `n/a`) instead of awarding points. The
injection scan still runs, and the integrity gate still applies. The
machine-only text ratio is still reported, marked "not scored".

**Consequence.** Hidden text with no extractable facts does not affect the
score when nothing else is comparable. It stays visible in the report through
the unscored ratio finding and the layers list.

## Addendum C (2026-12-05): heuristic CSS-hidden detection

Most real hiding is done with classes, not inline styles, and the first
version counted class-hidden text as visible.

**Decision.** Read inline `<style>` blocks and up to 5 same-origin linked
stylesheets (500 KB each, sharing the page's time budget; `--file` mode reads
inline `<style>` only). Recognize only top-level rules with a simple selector
(`.class`, `#id`, `tag.class`, `tag#id`) and:

- `display: none` / `visibility: hidden` → layer kind `css-hidden`;
- `position: absolute` + `clip`/`clip-path` + 1px width or height → `sr-only`.

There is no cascade, specificity or inheritance evaluation, and the output
labels these layers "heuristic". To limit false positives, an element is not
treated as hidden when:

- it carries a class that shows it at a breakpoint (a `display` rule inside
  `@media`/`@supports`/`@container`, or a Tailwind-style `md:` variant);
- it looks like interactive UI that a script opens (class names like
  menu/dropdown/modal/collapse/tab-pane, or `role=dialog|menu|tooltip|tabpanel`);
- a visible control reveals it (`aria-controls`, `href="#id"`).

Rules inside conditional at-rules never hide anything.

`sr-only` text serves screen-reader users, so it is checked for claims and
injection but never counted in the machine-only text ratio.
