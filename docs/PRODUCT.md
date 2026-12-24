# Product principles

How to decide when a change could go more than one way. Background:
[vision.md](vision.md).

1. **Truthful before flattering.** The tool helps a page be represented
   correctly. It never suggests a change that tells machines something people
   are not told.
2. **Every verdict traces to a readable rule.** No ML or LLM call in the audit.
3. **Precision over recall.** A false accusation costs more trust than a missed
   finding. Label heuristics as heuristics.
4. **Say what was not checked.** "Not checked" is a valid result. Never turn a
   missing input into a pass, a failure or a guessed score.
5. **Drafts are reported, not scored.** See
   [ADR-0005](adr/0005-experimental-standards-are-advisories.md).
6. **A polite client.** Identify honestly, pause between requests, honor
   `Retry-After`, never bypass bot protection.

## Needs a decision from the owner

- Score weights, the integrity gate, or anything that moves existing scores (ADR)
- Exit codes, or a breaking change to the JSON schema
- A new runtime dependency
- Publishing to npm
