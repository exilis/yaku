# Drift note — the budget stops existing when a provider reports no cost

**Date:** 2026-07-27
**Spec:** `docs/allium/yaku-core.allium`, rule `StopAtBudget`
**Severity:** non-blocking; pre-existing, made reachable by multi-model support
**Status:** closed in the spec (2026-07-27) — see "Resolution" below. Implementation
follows as a separate change.

## The gap

`StopAtBudget` states that the per-language budget "requires a provider that
reports dollar cost." The precondition is acknowledged. What the spec does not
say is what happens when it is not met.

Today the answer is: nothing, quietly. The cost tracker accumulates
`usage.usd ?? 0` (`packages/core/src/cost/budget.ts:15`), and
`budgetExceeded()` compares that running total against `maxUsd` (`:19-21`). A
provider that returns
no `usd` therefore contributes zero on every call, the total never rises, and
`maxUsd` never trips. A user who set a budget has no budget, and nothing tells
them.

The consequence is worse than an absent figure. `CostTracker.total` is
initialised to `{ inputTokens: 0, outputTokens: 0, usd: 0 }` (`:9`) and the
`?? 0` coercion keeps it a number, so `summarize()`
(`packages/core/src/orchestrator/translate.ts`) reports `cost: { ..., usd: 0 }`
and omits `budgetHit`. The caller is not handed a missing number they might
question — they are handed **`0`**, which reads as "this run was free" when the
truth is "nobody measured". `CostSchema.usd` is already
`z.number().optional()` (`packages/core/src/schemas/response.ts:7`), so absence
is representable; nothing produces it.

## Why it becomes reachable now

Until now the only working provider was `OpenAIProvider`, which always produces
a `usd` figure — from `OPENAI_PRICING` when the model is known, and from
`FALLBACK_PRICE` when it is not. The precondition was met by construction, so
the unmet branch was unreachable in practice.

Gateway providers change that. OpenRouter normally returns `usage.cost`, but it
is a field on a response rather than a local computation, and it can be absent —
BYOK routing is the plausible case. The unmet precondition becomes a real state
the engine can enter.

The generic `openai-compatible` provider makes it not merely reachable but
routine: an endpoint such as a local vLLM has no cost to report at all, so every
call in such a run is unpriced.

## What the code does about it now

The gateway provider surfaces a missing cost rather than swallowing it, so the
condition is at least visible at the provider boundary. That is a mitigation,
not a contract.

## What the spec could say

Two candidate shapes, neither implemented:

1. **Make it an error.** If `budget.maxUsd` is set and the provider reports no
   cost, fail the request rather than running unbounded. Honest, and arguably
   what a user who typed a budget expects. Breaking for anyone currently relying
   on a cost-less provider with a nominal budget set.

2. **Make it observable.** Add a `budget_unenforceable` status alongside
   `budget_hit`, so a caller can tell "the budget was never in force" from "the
   budget held". Non-breaking, and it turns a silent failure into a reported
   one.

Option 2 is the smaller change and fits how the engine already reports loop
outcomes as statuses.

## Resolution (2026-07-27)

Option 2, at the per-language level rather than as a `GroupLoop` status.
`docs/allium/yaku-core.allium` now says:

- `LanguageResult.cost_usd: Decimal?` — the measured spend. A number is a
  measurement (`0` is a real, measured zero); `null` means nothing measured it.
  Rule `AccumulateReportedCost` adds a reported cost only while the figure is
  still measured; rule `LeaveCostUnmeasured` sets it to `null` on the first
  unpriced call, and it stays `null` for the rest of the language.
- `LanguageResult.budget_unenforceable` (derived) —
  `budget_max_usd != null and cost_usd = null`. The third outcome: the caller
  set a ceiling and nothing was ever compared against it. Distinct from "the
  budget held" and from `GroupLoop.status = budget_hit`.
- `StopAtBudget` gains `requires: languageresult.cost_usd != null`, so the
  `running -> budget_hit` transition is only reachable against a measured
  spend.

`budget_unenforceable` was not modelled as a `GroupLoop` status: `GroupLoop.status`
is the loop's stop reason, and an unenforceable budget does not stop the loop —
it runs to `accepted` or `max_iterations` as usual. Encoding it there would have
forced one field to carry two independent facts. The budget is per target
language (`LanguageResult.budget_max_usd`), so its enforceability belongs there.

Non-breaking: a cost-reporting provider produces exactly the response it does
today (`usd` a number, `budget_unenforceable` false, so no new field surfaces).
The change is only visible in the state that is currently misreported.

## Implementation still outstanding

The spec now describes the state; the engine does not yet produce it. Closing
the loop means: `CostTracker` distinguishing "unpriced call seen" from a zero
total and emitting `usd: undefined` in that case, and `summarize()` emitting the
unenforceable-budget flag alongside `budgetHit`. Repo rule 5 applies to the
reporting side — the flag must appear identically in the CLI, HTTP API and MCP
responses, which it does by construction since all three return the same
`translate()` response.
