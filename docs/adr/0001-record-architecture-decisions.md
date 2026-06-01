# ADR-0001: Record architecture decisions

- **Status:** Accepted
- **Date:** 2026-06-02

## Context

We want design decisions to be discoverable and revisitable as the project
evolves toward (possible) integration into the Noesis / Noema ecosystem.

## Decision

Use lightweight Markdown ADRs in `docs/adr/`, numbered sequentially. Each ADR
records context, the decision, and consequences. ADRs are immutable once
accepted; a reversal is a new ADR that supersedes the old one.

## Consequences

- Low overhead, version-controlled rationale.
- New contributors can read the "why," not just the "what."
