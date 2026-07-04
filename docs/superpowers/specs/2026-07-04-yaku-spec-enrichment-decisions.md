# yaku Spec Enrichment — Decision Log

**Spec:** `docs/allium/yaku-core.allium`, `docs/allium/yaku-autotune.allium`
**Date:** 2026-07-04

## Why this approach

The original `yaku-core.allium` covered 6 rules of the engine's happy path and
carried 20 checker warnings (every status unreachable, every entity unused —
the spec was declarative prose in entity clothing). Two options were
considered:

1. **Leave the spec minimal** and rely on tests as the behavioral record.
   Rejected: the repo had already accumulated spec-invisible load-bearing
   behavior (budget stops, back-translation demotion, profile-merge ordering,
   TM invalidation guards) that a reviewer could silently regress.
2. **Enrich the spec to full lifecycle coverage** with connected status flows
   (creation rules assign initial statuses, transition rules move them), plus
   a second spec for the autotune optimizer whose integrity guarantees
   (hermetic evaluation, floor-gated activation) are the product. Chosen.

## What was explicitly rejected

- **Speccing the eval harness (`eval/*.mjs`)** — measurement tooling, not
  product behavior. A drifting eval script can't hurt a caller.
- **Speccing provider/TM storage internals** — the engine contract is
  deliberately storage- and provider-agnostic; pinning SQLite/pgvector/OpenAI
  mechanics into the spec would turn every infra swap into a spec change.
- **Modeling `unchanged` SegmentResult status** — reserved in the response
  schema for a future delta-translation feature; no code path produces it.
  Recorded as an exclusion note in the spec header instead of a dead state.
- **A `trigger` declaration section** — allium 3.0.4 has no standalone trigger
  declarations; rule `when:` clauses + `surface { triggers: ... }` blocks are
  the vocabulary. Binding names are lowercased entity names so the checker's
  status-flow analysis connects rules to entities.

## Consistency verification (weed pass, 2026-07-04)

A full spec-vs-code audit of all 23 rules/invariants found 21 consistent and
2 real code bugs, both fixed in the same change:

- **Back-translation laundering:** drift detected with no iteration slot left
  fell through to `back-translation-ok` and committed drifted output to TM.
  Now demoted to `max-iterations` (spec rule `DemoteOnBackTranslationFailure`).
- **Empty-translation commit:** an accepted empty-string draft was committed
  to TM, violating `TmEntry.NonEmptyTranslation`. Commit now skips empty text.

Spec-side fixes from the same audit: `TranslateFresh` was conditioned on
`reviewer_enabled` (the reviewer knob is real config, including via autotune
profiles — the old rule over-promised "neither alone is sufficient"
unconditionally), and `CommitAcceptedToMemory` no longer misuses `group_key`
as a source language. Non-blocking gaps are tracked in
`docs/allium/drift-notes/2026-07-04-spec-enrichment.md`.

## Key external constraints

- **allium CLI 3.0.4** exits non-zero for _any_ diagnostic (info included);
  CI must gate on error-severity findings in the output, not the exit code.
- **`allium check` does not reliably validate field references through
  bindings** — a green check is necessary, not sufficient; the weed pass
  (manual spec-vs-code audit) is the consistency instrument.
- The engine schema (`TranslationResponseSchema`) is the wire contract for
  three surfaces at once; spec rules that constrain it (round-trip guarantee,
  per-segment isolation) are effectively API commitments.
