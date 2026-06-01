# ADR-0003: Independent analyzers with fixed-budget scoring

- **Status:** Accepted
- **Date:** 2026-06-02

## Context

We need a scoring model that is transparent, extensible, and testable. Options
considered: (a) a single monolithic scorer, (b) independent analyzers each
owning a point budget, (c) an ML-based scorer.

## Decision

Adopt **(b)**: each analyzer is a pure function returning an `AnalyzerReport`
with its own `earned`/`possible`. The scorer simply sums them and rescales to
0–100. Weights are constants inside each analyzer.

The factual-density check is an explicit, lexicon-based **heuristic**, clearly
labeled as such in output and docs.

## Consequences

- Adding/removing a check touches exactly one analyzer; the scorer is stable.
- Every verdict is explainable (no opaque model).
- Fixed weights are less nuanced than ML, but predictable and auditable — the
  right trade-off for a trust-focused tool.
- Product-centric weighting under-scores non-product pages on the Integrity
  consistency check; documented as a known limitation pending a page-type
  detector.
