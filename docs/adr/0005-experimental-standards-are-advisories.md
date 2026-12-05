# ADR-0005: Experimental standards are non-scoring advisories until stable

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

Agent-facing conventions are arriving faster than they stabilize: `llms.txt`
(a community proposal), UCP (an open standard on date-based versions), ACP
(beta), WebMCP (a W3C Community Group draft, not on the Standards Track), and
AI crawler tokens that each operator documents differently. A tool that
markets truthfulness must not reward or penalize a site for what is still a
moving draft.

The client-rendering advisory (commit a41ccb9) set the precedent: a signal
that tells the reader how far to trust the score, without changing it.

## Decision

1. A standard checked by this tool is recorded in
   `docs/standards-landscape.md` with owner, status, date checked and source
   URLs.
2. Unless a standard is stable **and** widely honored, its findings are
   **non-scoring**. They appear under "Standards advisories" in the text
   report and under `standards` in JSON.
3. If a claim about a standard cannot be confirmed from a primary source, its
   analyzer is **detection-only**: it may say "X was observed" but never "X is
   wrong" or "X is missing".
4. The one existing exception is kept: `llms.txt` presence keeps its 2-point
   metadata weight from ADR-0003. Its new spec-conformance checks are
   non-scoring.
5. robots.txt AI access policy is reported, never scored. Blocking AI agents
   is a legitimate choice. Only internal contradictions are flagged (for
   example, publishing `llms.txt` while every AI crawler is disallowed from
   fetching it).

## Consequences

- Scores stay comparable as drafts change. Moving a standard into scoring
  needs a new ADR.
- The report is honest about maturity: readers can see the signals without
  being pushed to adopt drafts.
- Standards with no documented public signal (ACP today) get no detector.
  That gap is documented instead of filled with guessed paths.
