# Drift note — the budget stops existing when a provider reports no cost

**Date:** 2026-07-27
**Spec:** `docs/allium/yaku-core.allium`, rule `StopAtBudget`
**Severity:** non-blocking; pre-existing, made reachable by multi-model support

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

## Why it becomes reachable now

Until now the only working provider was `OpenAIProvider`, which always produces
a `usd` figure — from `OPENAI_PRICING` when the model is known, and from
`FALLBACK_PRICE` when it is not. The precondition was met by construction, so
the unmet branch was unreachable in practice.

Gateway providers change that. OpenRouter normally returns `usage.cost`, but it
is a field on a response rather than a local computation, and it can be absent —
BYOK routing is the plausible case. The unmet precondition becomes a real state
the engine can enter.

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

## Why it is not being fixed here

It is a pre-existing behavioural gap, not a defect introduced by multi-model
support. Fixing it means adding a rule and a status to the core contract, which
is a separate spec change with its own surface obligations across CLI, HTTP API
and MCP. Bundling it into a provider change would put a contract amendment
inside work the spec classes as provider internals.
