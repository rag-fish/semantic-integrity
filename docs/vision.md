# Vision

## The problem

The web is shifting from *search → links → human evaluates* to
*question → AI synthesis → recommendation*. When an LLM answers on a user's
behalf, the page no longer speaks to a human reader first — it speaks to a model
that extracts, summarizes, and decides whether to cite it.

This introduces new failure modes:

- truthfulness degradation
- recommendation manipulation and hidden sponsorship
- semantic ambiguity and weak provenance
- hallucination amplification when structure is missing or inconsistent

A new optimization layer is forming on top of SEO: **AEO / GEO / LLMO**
(Answer Engine / Generative Engine / LLM Optimization).

## The stance

`semantic-integrity` embraces a deliberate duality:

- **Truthfulness** — a future where AI rewards product quality, factual clarity,
  structure, provenance, and transparency.
- **Practical reality** — businesses will invest in AEO/GEO/LLMO because
  recommendation surfaces have real economic weight.

The project supports **trustworthy optimization**, not manipulative optimization.

> This is not "how to trick ChatGPT."
> This is "how to be represented correctly by AI systems."

## The core principle: Representation Parity

> Every machine-facing layer must state the same facts as the human-visible
> page.

A page now has several audiences: people read the rendered page, and machines
read JSON-LD, meta tags, `llms.txt`, commerce manifests and, more and more,
text written only for LLMs and hidden from people. When those layers agree, an
answer engine can represent the page correctly. When they disagree, either the
site has an integrity bug (a stale price in one layer) or it is cloaking:
telling the model something it would not tell a person.

Representation Parity is how this tool separates legitimate optimization from
manipulation. Making machine layers clearer and richer is welcome. Making
them *say something different* is not. See
[ADR-0004](adr/0004-representation-parity.md).

## What success looks like

A developer or content owner runs one command against a URL and gets an
honest, actionable report: what an LLM can confidently understand, what is
ambiguous, where any machine-facing layer disagrees with what people see, and
where provenance is weak. Fixing the warnings should make the page *more truthful and clearer*,
never more manipulative.

## Non-goals

- spammy ranking manipulation / black-hat SEO
- recommendation gaming or prompt injection of answer engines
- any "exploit the model" tactic
- ranking new agent standards (UCP, WebMCP, …) before they are stable: they are
  reported, not scored, until they settle (see
  [ADR-0005](adr/0005-experimental-standards-are-advisories.md))
- judging whether a site *should* block AI crawlers: blocking is a legitimate
  choice; only contradictions are flagged

## Long-term

`semantic-integrity` may eventually integrate into the Noesis / Noema ecosystem
as the component that audits *how AI interprets the world*, while remaining a
standalone, independently useful tool.
