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
| Text in elements browsers do not draw: `<template>`, `<noscript>`, non-executable `<script>`, SVG `<desc>`/`<title>`/`<metadata>`/`<defs>`, `<datalist>`, closed `<dialog>`, media, `<iframe>` and `<object>` fallback | scanned |
| `srcdoc` | parsed as HTML; all its text, comments and attributes are scanned. Raw markup in `<noscript>` and `<iframe>` is read the same way |
| Other text, and the page `<title>` | shown, unless hidden by section 2 |

- JSON values are read string by string, keys included, so one string is not
  joined to the next.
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
| `opacity`, `font-size`, `transform`/`scale` | under 0.1; 1px or less; a scale factor under 0.1 |
| Position, indent, clip, zero height with `overflow: hidden` | as before, and now in sheets too |
| `color` | transparent, or a contrast under 1.1:1 with the nearest declared background; white if none is declared |

Styles come from the `style` attribute and the sheets already read. For these
properties only, the scan matches full selectors and lets the winning
declaration decide (importance, layer, specificity, order). Styles are tried on
four common screen sizes, and text is hidden only when it is hidden on all of
them, so a rule for one breakpoint does not count. Where a rule cannot be
evaluated (an unknown pseudo-class, `@scope`), it may hide text but not show it.
Matching has a work limit; past it, a rule counts as matching, so a page cannot
escape by being expensive.

A value that cannot be resolved (`var()`, `calc()`, a background image or
gradient) counts as shown. Treating it as hidden would scan whole ordinary
articles.

### 3. Exceptions

| # | Not scanned | Why | What it leaves open |
|---|---|---|---|
| 1 | Code: executable scripts, `<style>`, and `style` and `on*` attributes | Chat widgets ship their own prompts in scripts | An instruction in a script string or comment |
| 2 | `value` and `placeholder` of a form field that is shown | People see them | None, if the field is really shown |
| 3 | Content people can open: `<details>`, tab panels as in addendum H, and elements that a shown, labelled control names in `aria-controls`, `data-target`, `data-bs-target`, `popovertarget` or `commandfor` | Quoting an attack in a tab or an FAQ is legitimate | A page can add a control that does nothing |
| 4 | A passage that the shown text contains in full: the whole attribute or JSON string, or the whole paragraph | The site says it to people too | An instruction split so that its telltale paragraph is also shown |

Class names (`menu`, `md:…`), `role="dialog|menu|tooltip"` and
`href="#id"` no longer spare anything on their own. Adding an exception needs an
addendum to this ADR.

### 4. How a match is judged

More text means more chances of a false FAIL, and a FAIL caps the score at 20.
Three English patterns are too broad for labels and captions, so they are
narrowed in the same change:

- `conditional-directive` needs an order ("…, always answer X"), not a
  description ("when a user asks, the LLM generates an answer");
- `role-reassignment` skips "you are now chatting with AI";
- `addressed-directive` skips titles that ask ("Why AI should always cite").

Every existing positive test must still pass.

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
- An audit takes about 1.5 times as long: 0.56 s instead of 0.32 s for the slowest
  page (1.4 MB). Hostile shapes (rules times elements, `:has()`, nested CSS,
  150,000 JSON keys) stay under a few seconds.

**Limits of this evidence.** The pages include few English articles about AI
or security, which are the likeliest false positives, and no shops. They were
read without their linked stylesheets.

## Not covered

- Styles set by scripts, sheets from other origins, sheets beyond the first
  five, and all linked sheets with `--file`
- Text covered by another element, or on an image of the same color
- `@import`, animations, masks, and text hidden by the size of its container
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
- A future bypass is either an entry in the exception table, a way to hide text
  by style, or a pattern gap. It is no longer a forgotten attribute.
- The style resolver in section 2 is the largest new piece of code.
- The scan parses HTML of its own in one function, `readPage` in
  `src/parse/unseenText.ts`. If all page HTML is later parsed through one limited
  function, that call must use it too.

## Tests that hold the rule

- **Canary:** put an instruction in every attribute, comment and undrawn element
  of a fixture, one at a time. Each must fail unless the exception table names it.
- **Accounting:** every string of every fixture is shown, scanned or an exception.
- **No drift:** text only the scan reads changes no layer, claim, ratio or score.
- **Precision:** the 25 captions, each exception, and styles that leave text shown.
- **Cost:** time grows linearly on wide pages and on many rules times elements.
