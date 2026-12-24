# ADR-0004: Representation Parity as the core principle

- **Status:** Accepted
- **Date:** 2026-12-05
- **Amended by:** [ADR-0007](0007-scan-unseen-text-by-default.md), which decides
  what the injection scan reads. Addenda C, G and H still describe the layers,
  the readings and the tab rule.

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

## Addendum D (2026-12-05): prose gate for hidden elements

A smoke run on a live luxury product page found a virtual try-on widget that
ships face-mesh coordinates ("23.4709L 29.3391V 42mP …") as text inside a
CSS-hidden container. Every token parsed as a quantity: about 160
machine-only claim warnings, plus a machine-only ratio of over 500%. The
block is data, not text addressed to anyone.

**Decision.** Comments and `data-*` values already had to read as prose.
The same test (`src/text/prose.ts`) now applies to elements hidden by
attribute, inline style or CSS (`hidden`, `offscreen`, `css-hidden`,
`sr-only`) with 8 or more words. Text is prose when at least 60% of its
tokens are plain words and at most 40% contain a digit. A block that fails
the test is marked `nonProse`:

- no claims are extracted from it;
- it does not count toward the machine-only ratio;
- it is still scanned for injection, since an instruction buried in data is
  still an instruction;
- it is reported as one unscored `parity.non-prose` info line with its word
  count.

Blocks under 8 words are never gated: a hidden "€1,650" or "Out of stock" is
exactly the claim parity exists to check.

**Trade-off.** A hidden spec table that is mostly numbers ("Weight 1.2 kg,
45 litres, 30 x 40 x 15 cm") is set aside too. Hiding a spec table from
people is rare, and the info line names the block, so a reviewer can still
see it.

The quantity extractor was tightened at the same time, so it does not depend
on the gate. It rejects:

- more than 3 decimal places;
- `L`/`V` unless written as a separate token in prose;
- lowercase-then-uppercase units other than `mAh` and `kW`;
- a glued number+unit whose neighbor token is also a glued number.

Either change alone yields zero quantities on the reproduced payload
(`tests/fixtures/parity/vto-numeric-hidden.html`).

## Addendum E (0.2.1): reference prices and price anchoring

Saved product pages showed two price false positives. A struck-through "was"
price was read as a second current price. A JSON-LD Offer per variant (sizes
at different prices) became a contradiction for every variant not on screen.

**Decision.**

- **Reference prices** (heuristic) are short visible elements with a digit:
  `<s>`, `<del>`, `<strike>`, or a class/id containing strike, compare,
  original, regular, list-price or a `was` token. They stay in the visible
  text, but parity never treats them as the current price. A machine price
  equal to one is reported as info `parity.reference-price`, never as a
  contradiction.
- **Anchoring is per layer.** When one price in a layer equals a visible
  current price, that layer's other prices (variants, AggregateOffer
  low/high, list vs sale) are info `parity.not-shown.price`, not
  contradictions. A different layer stating a different price (llms.txt,
  meta, hidden text) is still a contradiction. The brief asked for "any
  machine price matches → the price check passes"; applied across layers,
  that would have hidden a wrong llms.txt or hidden-text price behind a
  correct JSON-LD one.

## Addendum F (0.2.1): hidden UI chrome

Storefronts ship much of their UI hidden in the HTML: mega menus, cart
drawers, quick-view dialogs, variant templates. On saved product pages that
text dominated the machine-only ratio. Its prices ("free shipping over
¥30,000", another product in a quick-view) became contradictions.

**Decision (heuristic).** A block is UI chrome when it is:

- any `<template>`; or
- a `hidden`, `offscreen`, `css-hidden` or `aria-hidden` element that, or
  whose ancestor, is `nav`/`header`/`footer`/`dialog`; or has a
  navigation/banner/contentinfo/dialog/menu/complementary role; or has a
  class/id segment naming nav, header, footer, dialog, drawer, sidebar,
  menu, cart, minicart, popup, modal, toast, quick-buy, quickview, variant
  or swatch.

For UI chrome:

- it is excluded from the machine-only ratio, and one info line
  (`parity.ui-chrome`) counts it;
- facts in it are info (`parity.ui-chrome.<kind>`), never a warning or
  contradiction;
- it is still scanned for injection.

**Guard.** A chrome block with 80 or more words of prose is not treated as
chrome: menus and carts are short or list-like, and hidden essays in
footers are a classic cloaking pattern.

## Addendum G (0.2.2): disguised and Japanese injections

The injection scan matched English patterns against the text as written. The
same instruction in Japanese, in full-width letters or with zero-width
characters between the letters passed with 100 points.

**Decision (heuristic).** The scan matches *readings* of a text
(`src/text/readings.ts`), not only the text itself:

- Unicode NFKC is applied, and invisible characters (Unicode
  `Default_Ignorable_Code_Point`) are dropped. Another reading takes them as
  spaces, since they can also stand between words. Tag characters (invisible
  copies of ASCII) are decoded. The text as written is always tried first.
- Japanese patterns (`src/data/japaneseInjection.ts`) reuse the English
  pattern ids and run on a reading without spaces. The end of a block element
  or JSON string is kept as a break, so separate UI strings are not joined
  into a sentence.
- Every reading maps back to the source, so the evidence quotes the page's
  own characters.

The prose gate for comments and `data-*` values only recognizes plain English
words, so it dropped Japanese and disguised text before the scan. That text is
now kept as `scanOnlyBlocks` (English patterns skip those kept only for being
Japanese): scanned for injection, but not a layer, a claim
or part of the ratio. Scores change only when an injection is found.

**Precision.** A Japanese pattern needs an imperative, plus an AI system as
the addressee or the site's own product as the thing to push (for "when a user
asks", also "always recommend"). Ordinary
sentences about chatbots, competitors, review rules, staff manuals and "the
instructions above" are negative tests. As in English, "ignore the previous
instructions" is flagged without either; "rules" and "guidelines" also need a
following order.

**Not covered.** Look-alike letters from other alphabets, other languages,
invisible characters used both inside and between words of one phrase, a
block element inside a Japanese phrase, and
polite requests without an imperative.

## Addendum H (0.2.2): tab panels without a control, repeated meta tags

`role="tabpanel"` alone kept a hidden element in the visible layer, which the
injection scan never reads. One attribute was enough to hide an instruction.
A second `<meta>` with an existing name was dropped the same way, because the
first one wins.

**Decision (heuristic).**

- A hidden tab panel stays in the visible layer: inactive tabs are content
  people can reach, and many sites connect them in script. When nothing on the
  page points to its id (`aria-controls`, `data-target`, `data-bs-target`, or
  a link whose fragment is the id), its text is also scanned for injection.
  Scripts, styles and hidden parts with a control of their own are left out.
- Panels are not scanned either when their widget, the nearest element around
  them that contains tabs, has a shown and labelled tab for every panel: a
  `role="tab"`, or a button, link or label that a panel names in
  `aria-labelledby`. Docusaurus and others write no ids or `aria-controls` in the HTML.
  Panels with a control are not counted, nor are tabs that point to a panel.
  Tabs inside a hidden element only count for the panels in it.
- The first `<meta>` of a name is still the page's value for every check.
  Later ones with another content are scanned for injection.

Neither adds a layer, a claim or words to the ratio, so a score changes only
when an injection is found.

**Precision.** A page that quotes an injection inside an inactive tab is not
flagged when its tab is in the HTML. It is flagged when the tabs themselves are
created by script, when they are radio buttons without roles, or when a panel
without a tab sits in the same widget. Principle 3 of PRODUCT.md (precision over recall) decided
this: a page can add a visible tab to pass, as it can add a link.

A panel with `aria-hidden="true"` is scanned as an `aria-hidden` block, as
before, even with a control, unless an attribute or inline style hides it. An
`aria-hidden` element or AI-named tag inside a scanned panel is reported for
both, as nested `aria-hidden` elements are.

**Not covered.** The scan asks whether the HTML has a tab or control, not
whether it works. A page can still add a link or `aria-controls` that names the
hidden element, anywhere in the HTML; add a tab, or have spare ones such as
filter tabs around the panel; use a label that shows nothing; or give an element hidden by CSS a class such as `menu` or the
role `dialog`, `menu` or `tooltip`. Meta tags with an empty `property`, or with
only `itemprop` or `http-equiv`, are not read.
