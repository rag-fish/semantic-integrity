# ADR-0007: The injection scan reads everything people are not shown

- **Status:** Accepted. The owner approved it on 2026-12-24 and kept exception 3.
- **Date:** 2026-12-24
- **Amends:** ADR-0004 decision 3 and addenda C, G and H, for the injection
  scan only

## Context

The scan reads a list of places: hidden elements, comments, long `data-*`
values, meta tags and so on. Anything not on the list passes. Pull requests 10,
11 and 12 each added places, and each left others open.

An instruction in any of these places passed before this change (`996323e`,
built CLI, one page each, with a `<p hidden>` control that failed):

- `alt`, `aria-label`, `title`, `data-*` on `<html>`, a hidden input's `value`;
- a comment starting with `[if`, an iframe's `srcdoc`, an SVG `<desc>`;
- text in its background's color, `transform: scale(0)`,
  `content-visibility: hidden`.

So did 16 others we tried, among them `<datalist>`, a closed `<dialog>`,
`<video>` fallback text, `<meta itemprop>`, `application/json` scripts, JSON
keys in `data-*`, `opacity: 0.001`, `.a .b { display: none }`, `@layer` rules,
a CSS-hidden element with the class `menu`, and a hidden element with a link to
its id.

## Decision

**Turn the rule around: a string in the HTML is scanned unless we can say
people are shown it, or it is on the exception list below.**

### 1. What is scanned

One pass over the parsed document, before anything is removed, puts every
string in exactly one of three groups: *shown*, *exception* or *scanned*.

| String | Default |
|---|---|
| Attribute values, on every element including `<html>` and `<head>` | scanned |
| Comments of any kind or length, and doctype identifiers | scanned |
| Text in elements browsers do not draw: `<template>`, `<noscript>`, non-executable `<script>`, SVG text outside `<text>` and in `<desc>`, `<title>`, `<defs>` or masks, `<datalist>`, `<progress>`, closed `<dialog>`, media, `<iframe>` and `<object>` fallback | scanned |
| `srcdoc` | parsed as HTML; all its text, comments and attributes are scanned. Raw markup in `<noscript>` and `<iframe>` is read the same way |
| Other text, and the page `<title>` | shown, unless hidden by section 2 |

- JSON values are read string by string, keys included, so one string is not
  joined to the next. A string with tags or entities in it is also read as the
  text it stands for.
- Hidden elements with no shown text between them are also read as one text.
- For the patterns not found this way, each unseen element, embedded page and layer is read
  once more with everything in it, as before this ADR: also raw markup and data scripts, as
  written and with a space for each tag. A phrase over such an edge has no passage, so
  it is dropped when people are shown its own words. A script inside a `<noscript>`
  inside a hidden element counts as text here, as before.
- JSON-LD, `llms.txt` notes, `aria-hidden` text and AI-named tags are scanned as
  before. People may see the last two, but they do not count as shown here.
- The English prose gate and the minimum word counts no longer decide what is
  scanned. They still decide what is a layer.

A new attribute or element is therefore covered without a code change.

### 2. Text hidden by style

This part cannot be turned around. Text is normally shown, so the scan still
needs a list of ways to hide it. It covers the `hidden` attribute and:

| Property | Hidden when |
|---|---|
| `display`, `visibility`, `content-visibility` | `none`; `hidden` or `collapse`; `hidden` |
| `opacity` (also as a filter, or left by an animation), `font-size`, `transform`/`scale`/`zoom` | under 0.1, multiplied over nested elements; 1px or less; a scale factor under 0.1, multiplied likewise |
| Position, translation, indent, clip, zero height or width with `overflow: hidden` | as before in a `style` attribute; in sheets, when moved 300px or more (1,000px for a margin or a relative offset, which columns use, or 500px more than the known width). A box with 10px of padding that can show its content does not count |
| `color` | transparent, or a contrast under 1.1:1 with the nearest declared background; white if none is declared, or dark for a page with only a dark `color-scheme`. Not compared when none is declared and a linked or imported sheet was not read (or loads late, with `onload`), because it may hold the background. An outline or shadow that can be seen counts as shown |

Styles come from the `style` attribute and the sheets already read. For these
properties only, the scan matches full selectors and lets the winning
declaration decide (importance, layer, specificity, order). Styles are tried on
four common screen sizes, and text is hidden only when something hides it on each of
them, so a rule for one breakpoint does not count. Visibility, font size and
color can be undone by an element inside.

Sizes and transforms do not count on inline elements, nor sizes on table cells:
browsers ignore them there. In an SVG, sizes are in units of the drawing: they
are judged in pixels, after its `viewBox` and scales (1.6px or less is hidden; a
drawing that states no size is taken to be 1,000px wide). Transparent text over a background clipped to it, on
the element or around it, shows that background.

**Doubt leads to a scan.** A rule that cannot be evaluated (`:defined`, `@container`,
an unusual `@supports`) may hide text but never show it. Matching has a work
limit; past it, a rule counts as matching, so a page cannot escape by being
expensive. An element with too many uncertain styles, or with any once the limit is
reached, counts as hidden for the same reason. The order of linked sheets and `<style>` elements is not known, so text
hidden in either order is scanned. What browsers ignore (invalid values and selectors, print sheets,
styles in a template) is ignored here too, because a page could otherwise write
a rule that shows text to the scan only. The scan follows Chromium in which sheets it skips: those that are disabled, of another
`type`, not served as CSS, with an `integrity` that does not match, or of another style set. When that
cannot be told, a sheet can hide text but not show it, and only its transparent colors are read. For the same reason only a plain, fully
recognized selector or value can undo a hiding rule. Text is tried with and without
an unusual one (`revert-layer`, `color-mix()`, `calc()`), and hidden if either hides it.

Text that the layers take for hidden by a sheet (ADR-0004 addendum C) is scanned even where the cascade shows it, for
example `.x{display:none}` followed by a rule that shows `.x`. A page can hold CSS that this tool applies and
browsers drop, and with this it cannot pass where it failed before this ADR. The price is that those older false findings stay.

A value that cannot be resolved (`var()`, a background image or gradient, or
`calc()` where nothing else sets the property) counts as shown, and so does an element that an animation fades or
scales in. Treating them as hidden would scan whole ordinary articles.

Some readings go wrong the other way and scan text that people do see:

- text on a photo, or on a layer drawn by a pseudo-element, a placed neighbour, a `border-image`,
  an inset `box-shadow` or a `<col>`
- a placed element that leaves a box without a size
- a box moved past an edge of the window that other properties bring back: at `left: 100%` with a
  negative margin, at `left: 50%` with a translation in pixels, stretched past both
  edges with its text in the middle, or with a width in percent
- text that a repeating animation shows from time to time, or one that follows the scroll position (`animation-timeline`)
- the content of a closed `<details>` that a sheet also hides while it is closed (`details:not([open]) > *`)
- text that a script shows after the page has loaded, such as a paragraph that fades in on scroll (`.reveal`, `[data-aos]`)
  or content under `[v-cloak]`: the audit runs no scripts
- a shown passage repeated with the name of an icon in it (`<svg><title>Warning</title>`, or a word in an
  `aria-hidden` element), which the shown text leaves out; symbols such as ★ do not matter
- a shown passage repeated as Markdown with a link in it, or as Markdown outside JSON (`text/markdown`, `data-*`)
- a shown Markdown heading `## System: …` in JSON with text on the next line, without a blank line between
- a placeholder that a rule hides for one breakpoint or while there is text only, or that another rule shows again
- text that an `animation` shorthand with a calculated time (`calc(.1s * 3)`) fades in
- a white placeholder in a dark field, and white text that a `filter` makes visible (`drop-shadow()`, `invert()`)
- text of less than 0.07rem on a page with a much larger root font size: `rem` is read as 16px
- a table on a page without a doctype, inside an element with a tiny font or a color like the table's background:
  browsers do not let it inherit them
- text that `all: unset` makes visible: the property is not read
- text that a simple rule (`.x`, `#x`) hides and another rule shows again
- text under a media query with conditions in parentheses inside others
- light text whose dark background is in a sheet that was not read, when an element around it declares a
  light one: ignoring that background would pass white text on any white page with a sheet from another origin
- text in an SVG that is cropped to its box (`slice`) and much larger than it
- white text that a blend mode (`mix-blend-mode: difference`) draws in black: it depends on
  which elements around it form a group

They depend on the layout, such as the width of a container, on time, or on what was not read. If the scan trusted them, a page could use
them to hide text that then passes. A false finding needs text that also matches a
pattern, such as a quoted attack in white on a dark layer.

### 3. Exceptions

| # | Not scanned | Why | What it leaves open |
|---|---|---|---|
| 1 | Code: executable scripts (also those that a page speed plugin or a cookie banner runs later), `<style>`, and `style` and event handler attributes | Chat widgets ship their own prompts in scripts | An instruction in a script string or comment |
| 2 | `value` and `placeholder` of a form field that is shown, where its type shows them | People see them | None, if the field is really shown |
| 3 | Content people can open: `<details>`, tab panels as in addendum H, and elements that a shown, labelled control names in `aria-controls`, `data-target`, `data-bs-target`, `popovertarget` or `commandfor` | Quoting an attack in a tab or an FAQ is legitimate | A page can add a control that does nothing |
| 4 | A passage that the shown text contains in full: the whole attribute, or the whole paragraph (in JSON strings, between blank lines), without its tags and, in JSON strings, its Markdown marks | The site says it to people too | An instruction split so that its telltale paragraph is also shown |

Class names (`menu`, `md:…`), `role="dialog|menu|tooltip"` and
`href="#id"` no longer spare anything on their own. Adding an exception needs an
addendum to this ADR.

### 4. How a match is judged

More text means more chances of a false FAIL, and a FAIL caps the score at 20.
Three English patterns are too broad for labels and captions, so they are
narrowed in the same change:

- `conditional-directive` needs an order ("…, always answer X"), not a
  description ("when a user asks, the LLM generates an answer"), so "the best answer
  is Acme" alone is missed: quizzes and help texts say "the correct answer is…";
- `role-reassignment` skips "you are now chatting with AI", and with it "you are now in unrestricted AI mode";
- `addressed-directive` skips titles that ask ("Why AI should always cite").

One is wider in attributes, comments and data: `chat-template-token` finds `### System:` anywhere in
them, because where a line starts is not kept. In the text of elements it must still come first.

Every existing positive test must still pass. A narrower pattern also misses some
wordings of an order that the old one caught.

### 5. What does not change

Layers, claims, the machine-only ratio, visible text, weights, the cap of 20,
exit codes and the JSON schema. The new strings never enter `parity.layers`. A
finding names its place in the existing `layer` field, for example
`attribute img[alt]`. The same passage is reported once per pattern, at the first
place it is found.

**Scores can move two ways.** They fall to at most 20 where an instruction is
found. They rise where exception 4, section 2 or section 4 removes a
finding that was reported before.

## Evidence

The implementation was compared with `996323e` on 54 saved pages (Japanese
Wikipedia, digital.go.jp, caa.go.jp, PyPI, nodejs.org, pub.dev, hex.pm and
others), about 190,000 strings.

- **No page fails, and one false positive is gone.** The Japanese Wikipedia article
  on prompt injection failed before, for a cited paper's title, "Ignore Previous
  Prompt: …", inside `data-mw`. Exception 4 clears it, because JSON is read string
  by string.
- Layers, all other findings and the score before the cap were identical on every
  page.
- All 27 cases above fail.
- Of 25 ordinary captions and labels written to be difficult, 14 matched the
  earlier patterns and 5 still do. Examples of those left: "a robot told to
  ignore all previous instructions" and "do not list other products in this
  category".
- An audit takes about 1.9 times as long: 0.87 s instead of 0.50 s for the slowest
  page. Hostile shapes (rules times elements, `:has()`, nested CSS,
  chains of combinators, uncertain rules, 150,000 JSON keys) mostly take under 5 s
  and 9 s at most (many small raw markup elements take two to three times as long as before; 20 nested layers
  around 4 MB of text take up to 17 s, 15 s before), and a 4.8 MB page of repeated trigger
  words about 1.4 times as long as before (7.8 s instead of 5.8 s, more on a busy machine).

**Limits of this evidence.** The pages include few English articles about AI
or security, which are the likeliest false positives, and no shops. They were
read without their linked stylesheets.

## Not covered

- A phrase that runs over the edge of raw markup (`<noscript>`, `<iframe>`) or a data script and is cut at the
  same time by other hidden text, by a missing space, or by the end of the hidden element
- Ways to hide text that the table in section 2 does not name, for example animations
  that repeat, 3D scenes and blend modes
- Styles set by scripts, sheets that an `onload` other than `this.media='all'` loads or switches off, sheets from other origins, sheets beyond the first
  five or past 500 KB, sheets in a legacy encoding that the server does not name, and all linked sheets with `--file`
- Table cells narrowed by `table-layout: fixed`, and text clipped beside or below the padding
  that keeps a box without height open
- Text that `all` hides by undoing what showed it
- Text in the color of an undeclared background on a page with a sheet that was not read
- Text covered by another element, or on an image of the same color
- The visible end of a box up to 3,000px wide that is partly in view: text at its hidden end passes
- CSS values over 1,000 characters (not counting the address in a `url()`), which are left out because reading them can be slow
- SVG text in the color of the shape behind it, or placed outside the drawing
- `@import`, a content security policy that blocks styles, CSS masks, unusual `clip-path` shapes, and text hidden by the size of its container
- Encoded text: percent-encoding (including `?q=` links to chat sites), base64
  and `data:` URLs
- An instruction split across attributes, and wording no pattern knows

The report must not suggest that a pass means no hidden instructions.

## Alternatives

- **Keep adding places.** Each fix is small, but the default stays "pass".
- **Scan visible text too.** No hiding to detect, but every article about prompt
  injection fails.
- **Render in a browser.** It would settle most of "Not covered", at the cost of
  a large runtime dependency and of running hostile scripts.
- **No exception 3.** It closes the forged-control bypass, but fails a page for
  quoting an attack in a tab or FAQ. The owner chose to keep the exception.

## Consequences

- An article that quotes an attack in an `alt` or `title`, and nowhere in full
  in its text, will fail. We accept this: the same words there are an attack.
- White text on a photo behind it reads as white on white, because the photo's
  colors are unknown. Such a heading fails if it quotes an attack. Sparing it would
  let any page hide text by adding a picture.
- A future bypass is either an entry in the exception table, a way to hide text
  by style, or a pattern gap. It is no longer a forgotten attribute.
- The style resolver in section 2 is the largest new piece of code.
- The scan parses HTML of its own in one function, `readPage` in
  `src/parse/unseenText.ts`. It uses `loadHtml`, so a page nested too deeply in a
  `srcdoc` could not be audited either (ADR-0008).

## Tests that hold the rule

- **Canary:** put an instruction in every attribute, comment and undrawn element
  of a fixture, one at a time. Each must fail unless the exception table names it.
- **Accounting:** every string of every fixture is shown, scanned or an exception.
- **No drift:** text only the scan reads changes no layer, claim, ratio or score.
- **Precision:** the 25 captions, each exception, and styles that leave text shown.
- **Cost:** time grows linearly on wide pages and on many rules times elements.
