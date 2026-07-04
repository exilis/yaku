# Drift Notes — spec enrichment weed pass — 2026-07-04

Blocking findings from the weed pass (back-translation laundering, empty TM
commit, reviewer-knob scoping, wrong source_lang field) were fixed in code and
spec respectively; see `docs/superpowers/specs/2026-07-04-yaku-spec-enrichment-decisions.md`.

## Non-blocking findings

| Finding                                                                                                                                                                                                | Type         | Status              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ------------------- |
| Budget check is post-iteration and per-group: after a language's budget is blown, each remaining group still spends one draft+review before observing it. Worst-case overspend grows with group count. | coverage gap | accepted, follow-up |
| Per-language config overrides (`perLanguage` deep-partial merge semantics, `schemas/config.ts`) are load-bearing but unspecced.                                                                        | coverage gap | accepted, follow-up |
| Group assembly semantics (grouping by `metadata.group`, singleton/named-group namespace separation, input-order output sorting) underpin the round-trip guarantee but are unspecced.                   | coverage gap | accepted, follow-up |
| Bounded concurrency (`config.concurrency` worker pools in translate + batch) is tuned by autotune yet unspecced.                                                                                       | coverage gap | accepted, follow-up |
| CLI exit-code contract (ok=0 / partial=1 / failed=2) is a scripting contract, unspecced.                                                                                                               | coverage gap | accepted, follow-up |
| Trace attachment logic (summary-vs-full shaping, per-language override collection) unspecced.                                                                                                          | coverage gap | accepted, follow-up |
| Autotune objective semantics (lexicographic floor-then-cheaper comparison with epsilon, `objective.ts`) is selection logic, not rubric — arguably belongs in the spec.                                 | coverage gap | accepted, follow-up |
| Unscoreable-candidate handling (judge-failure fraction, failed segments scored 0, throwing candidates converted to rejects) unspecced.                                                                 | coverage gap | accepted, follow-up |
| "Exactly one change per iteration" (ProposeCandidate) is enforced by prompt instruction only; `validateCandidate` accepts multi-key proposals within bounds. Spec is stronger than code enforcement.   | style        | accepted, follow-up |
| `applyProfile` precedence chain includes a top-level `request.promptTemplates` fallback that cannot survive the strict request schema — dead-or-trap branch worth reconciling.                         | style        | accepted, follow-up |
| Prompt template leaf _keys_ are not restricted to known field names — an unknown key (typo) validates and is silently ignored by the merge.                                                            | style        | accepted, follow-up |
| Checker warnings accepted as inherent: `noExit` on terminal statuses (13x) and `entity.unused` on caller-supplied `Segment` (1x). Documented in the spec header / entity comments.                     | style        | accepted, permanent |
