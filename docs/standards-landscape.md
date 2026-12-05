# Standards landscape (snapshot)

**Date checked:** 2026-12-05. Every row below was checked against the primary
source linked in it on that date. Anything that could not be confirmed from a
primary source is marked **unverified**, and per
[ADR-0005](adr/0005-experimental-standards-are-advisories.md) any analyzer for
it is detection-only and non-scoring.

This file is a dated snapshot, not a living spec. Re-check sources before
changing an analyzer that depends on them.

## Summary

| Standard | Owner | Status (as published) | Statically checkable here | Used for |
|---|---|---|---|---|
| llms.txt | Jeremy Howard / Answer.AI (community) | Proposal v2.1, "open for community input" | Yes: `/llms.txt` structure and links | 2-pt metadata signal (existing) + non-scoring conformance findings |
| llms-full.txt | — | **Not part of the llms.txt spec** | Presence only | Informational note only |
| AI crawler tokens (robots.txt) | Each operator | Operator documentation | Yes: robots.txt rules per token | Non-scoring AI access report |
| Robots Exclusion Protocol | IETF | RFC 9309, Standards Track (Sept 2022) | Yes | robots.txt parser semantics |
| UCP | UCP Authors (Google, Shopify and others) | Open standard, date-versioned (examples use `2026-08-25`) | Yes: `/.well-known/ucp` JSON profile | Detection-only advisory |
| ACP | OpenAI + Stripe | Beta, date-versioned (latest stable `2026-04-17`) | **No public merchant-side signal documented** | Nothing (no detector) |
| WebMCP | W3C Web Machine Learning Community Group | Draft Community Group Report (4 Dec 2026), not on the W3C Standards Track | Partly: `<iframe allow="tools">`; declarative form attributes are a proposal only | Detection-only advisory |

## llms.txt

- **Owner:** Jeremy Howard (Answer.AI); the overview is hosted at
  <https://github.com/AnswerDotAI/llms-txt>. Published 2024-09-03. The page
  calls itself "v2.1 of the proposal" and the spec "open for community input".
  Page metadata shows date-modified 2026-11-28.
- **Structure (in order):**
  1. optional BOM;
  2. an H1 with the project/site name: **"This is the only required section."**;
  3. an optional blockquote summary;
  4. an optional `Base URL: https://…/` line (relative links resolve against it;
     otherwise against the URL the file was fetched from);
  5. zero or more markdown blocks (paragraphs, lists, code, H3+); **H1 and H2
     are reserved**;
  6. zero or more H2-delimited sections, each with an optional summary
     paragraph and a "file list" of `- [name](url): optional notes` items.
- **Links:** "relative to `Base URL:` or the file's own URL, or an absolute
  URL". Relative links are **allowed**.
- **Location:** `/llms.txt` at the root **or any subpath** (e.g.
  `/docs/llms.txt`); the most specific file applies.
- **Discovery:** `<link rel="describedby">` points to the llms.txt covering a
  page; `<link rel="alternate" type="text/markdown">` points to its markdown
  version.
- **Statically checkable:** H1 present and first; H1 not repeated; blockquote
  presence; H2 sections each containing well-formed link items; links resolve
  to http(s) URLs; reachability of listed links (bounded network probe).
- **Discrepancies with the original task brief:**
  - The brief listed an "Optional" section with special meaning. The current
    spec text does **not** give any H2 named "Optional" special semantics, so
    the tool does not check for one.
  - The brief asked to flag relative links. The spec **allows** them, so the
    tool resolves them (honoring `Base URL:`) and only flags links that cannot
    be resolved to an http(s) URL.
  - `llms-full.txt` is **not mentioned** in the spec. The tool reports its
    presence as information only, never as a conformance requirement.
- **Sources:** <https://llmstxt.org/>, <https://llmstxt.org/index.md>

## Robots Exclusion Protocol (RFC 9309)

- **Owner:** IETF. Standards Track, published September 2022.
- **Rules the parser implements:** case-insensitive product-token match;
  several `user-agent` lines may share one group; groups matching the same
  token are merged; fall back to the `*` group, otherwise no rules apply;
  longest match wins, `allow` wins a tie (SHOULD); `*` and `$` wildcards; `#`
  comments; rules before the first `user-agent` are ignored; `/robots.txt` is
  always allowed.
- **Access results:** 4xx → the crawler "MAY access any resources"; 5xx or
  unreachable → "MUST assume complete disallow".
- **Source:** <https://www.rfc-editor.org/rfc/rfc9309.html>

## AI crawler user-agent tokens

The robots.txt column records only what the operator states. "Not stated" means
the page gives opt-out instructions but no explicit compliance statement.

| Token | Operator | Purpose (operator's words, classified) | robots.txt | Source |
|---|---|---|---|---|
| GPTBot | OpenAI | training | not stated explicitly (opt-out via robots.txt) | [OpenAI bots](https://developers.openai.com/api/docs/bots) |
| OAI-SearchBot | OpenAI | search | not stated explicitly (opt-out via robots.txt) | same |
| ChatGPT-User | OpenAI | user-triggered | "robots.txt rules may not apply" | same |
| ClaudeBot | Anthropic | training | honored ("Anthropic's Bots respect … robots.txt") | [Anthropic help](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) |
| Claude-SearchBot | Anthropic | search | honored (group statement) | same |
| Claude-User | Anthropic | user-triggered | honored (group statement) | same |
| Google-Extended | Google | training control token (no separate crawler) | control token | [Google common crawlers](https://developers.google.com/search/docs/crawling-indexing/google-common-crawlers) |
| PerplexityBot | Perplexity | search ("not used to crawl content for AI foundation models") | not stated explicitly | [Perplexity bots](https://docs.perplexity.ai/guides/bots) |
| Perplexity-User | Perplexity | user-triggered | "generally ignores robots.txt rules" | same |
| Applebot | Apple | search (data may also train Apple models) | honored; falls back to Googlebot rules when Applebot is not named | [Apple](https://support.apple.com/en-us/119829) |
| Applebot-Extended | Apple | training control token ("does not crawl webpages") | control token | same |
| CCBot | Common Crawl | dataset (open web crawl archive; operator does not state a training purpose) | not stated explicitly (opt-out via robots.txt) | [Common Crawl](https://commoncrawl.org/ccbot) |
| meta-externalagent | Meta | training ("training foundation AI models or … indexing content") | not stated explicitly | [Meta crawlers](https://developers.facebook.com/docs/sharing/webmasters/web-crawlers) |
| meta-webindexer | Meta | search ("improve AI search result quality") | not stated explicitly | same |
| meta-externalfetcher | Meta | user-triggered | "may bypass robots.txt rules" | same |

**Discrepancy with the brief:** the brief asked for a training / search /
user-triggered classification. Common Crawl does not state a training purpose,
so CCBot is classified as `dataset` rather than guessed. Google-Extended and
Applebot-Extended are not crawlers; they are classified as `training-control`.

**Not covered:** tokens not on the operators' pages above (e.g. `anthropic-ai`,
`Claude-Web`, `Bytespider`, `Amazonbot`) are left out because they were not
confirmed from a primary source on the date checked.

## Universal Commerce Protocol (UCP)

- **Owner:** "UCP Authors", Apache-2.0; ucp.dev lists Google, Shopify and many
  others as co-developers. Google's page calls it "an open standard".
- **Status:** date-based versions; spec examples use `"version": "2026-08-25"`.
  No GitHub release was published at the time of checking.
- **Static signal:** "Businesses publish their profile at `/.well-known/ucp`."
  "A profile document is a JSON object with a required `ucp` member."
  "`ucp.version`, `ucp.services`, and `ucp.payment_handlers` are required."
  `ucp.capabilities` is optional. Hosting rules (HTTPS, no redirects,
  Cache-Control) were seen only in a summary, so they are **unverified** and
  not checked.
- **Tool behavior:** probe `/.well-known/ucp`; if it parses as JSON with a
  `ucp` object, report the version and whether the three required members are
  present. Detection-only, non-scoring.
- **Sources:** <https://ucp.dev/>, <https://ucp.dev/specification/overview/>,
  <https://github.com/Universal-Commerce-Protocol/ucp>,
  <https://developers.google.com/merchant/ucp>

## Agentic Commerce Protocol (ACP)

- **Owner:** OpenAI and Stripe ("Founding Maintainers"), Apache-2.0.
- **Status:** "currently in `beta`"; date-versioned, latest stable `2026-04-17`.
- **Static signal:** **none documented.** Integration is a server-to-server
  checkout API (OpenAPI/MCP) plus a product feed submitted to the AI platform.
  The site states: "We're working to create discovery mechanisms for AI
  platforms to identify businesses that have implemented ACP."
- **Tool behavior:** no detector. Guessing a path or markup would break the
  brief's "no guessing" rule.
- **Sources:** <https://www.agenticcommerce.dev/>,
  <https://github.com/agentic-commerce-protocol/agentic-commerce-protocol>,
  <https://developers.openai.com/commerce>

## WebMCP

- **Owner:** W3C Web Machine Learning Community Group. "It is not a W3C
  Standard nor is it on the W3C Standards Track." Draft Community Group Report
  dated 4 December 2026; editors from Microsoft and Google. Chrome offers it to
  "early preview program participants".
- **API:** imperative `document.modelContext.registerTool(...)` (not
  `navigator.modelContext`). Tools are registered from script, so they are
  **not statically observable**.
- **Declarative API:** "being explored separately … not part of the
  specification at this time". The explainer proposes `toolname`,
  `tooldescription` and `toolautosubmit` on `<form>`, and
  `toolparamdescription` on form controls.
- **Static signals the tool detects (all detection-only):**
  - `<iframe allow="…tools…">` (Permissions Policy feature in the spec);
  - forms carrying the explainer's `toolname` attribute (labeled "proposal");
  - inline script text containing `modelContext.registerTool` (heuristic text
    match only; the script is never run).
- **Sources:** <https://webmachinelearning.github.io/webmcp/>,
  <https://github.com/webmachinelearning/webmcp>,
  <https://github.com/webmachinelearning/webmcp/blob/main/declarative-api-explainer.md>,
  <https://developer.chrome.com/blog/webmcp-epp>
