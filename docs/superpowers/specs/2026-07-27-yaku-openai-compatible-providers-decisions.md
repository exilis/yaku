# yaku Multi-Model Support — Decision Log

**Spec:** `docs/allium/yaku-core.allium` (largely untouched — see "Why this is
mostly outside the allium contract")
**Date:** 2026-07-27

This log records _why_ multi-model support takes the shape it does: one
OpenAI-compatible base, a gateway provider on top of it, and no structured-output
enforcement. Implementation steps live in the accompanying plan.

## Context

`@yaku/core` shipped with two providers: `OpenAIProvider` and `MockProvider`
(which throws on use and exists only to validate wiring without an API key). The
`LLMProvider` interface was designed to be pluggable, but nothing was ever
plugged into it.

Two structural facts shaped every decision below.

**The config already promises per-role providers, and the runtime cannot deliver
them.** `ModelRefSchema` carries `{ provider, model, temperature }` for each of
`translator`, `reviewer` and `backTranslator`. But `createProvider` is called
once — by the CLI's `--provider` flag or `YAKU_PROVIDER` — and a single
`LLMProvider` instance is threaded into the engine. `ModelRef.provider` is read
nowhere at runtime. Setting `translator.provider = "anthropic"` and
`reviewer.provider = "openai"` sends both to whichever single provider the caller
constructed.

**`OpenAIProvider` does not use strict structured outputs.** It sends
`response_format: { type: "json_object" }` — the weak JSON mode — then parses,
validates against the Zod schema, and on failure retries once with an appended
instruction to return only valid JSON. Schema conformance is enforced by Zod
after the fact, not by the API.

The second fact is what makes this work portable: any endpoint that returns JSON
can be driven by the same loop.

## Decision 1 — reach many models through a gateway, not by adding vendors one at a time

**Chosen:** a single OpenRouter provider (`https://openrouter.ai/api/v1`),
reachable because OpenRouter is a drop-in for the OpenAI SDK via `baseURL`.

**Rejected: implementing Anthropic, Gemini and Ollama providers individually.**
Each vendor has its own wire protocol, its own structured-output mechanism, its
own usage shape and its own pricing table to maintain. That is three ongoing
maintenance surfaces for an open-source project whose core package deliberately
carries four dependencies.

**Rejected: fixing per-role providers first.** It is the deeper architectural
gap, and it remains open. But a gateway sidesteps it entirely for the case that
matters: one provider instance serves `anthropic/claude-sonnet-latest` as the
reviewer's `model` and `openai/gpt-latest` as the translator's, because the
engine already threads `model` per role. The gap is worth closing later for
users who want two _distinct_ endpoints; it is not on the path to "support
various models."

## Decision 2 — extract an OpenAI-compatible base rather than duplicating or mutating

**Chosen:** a new `OpenAICompatibleProvider` holding the request/parse/validate/
retry loop, parameterised by `name`, `baseURL`, `apiKey`, an optional
`responseFormat`, and a `costOf` strategy. `OpenAIProvider` and
`OpenRouterProvider` are thin configurations of it.

**Rejected: a standalone `OpenRouterProvider` duplicating the loop.** Lowest risk
to existing behaviour, but two copies of the retry-and-parse logic drift. The
parse-retry nudge in particular is subtle enough that a divergence would be
silent.

**Rejected: adding `baseURL` and a pricing option to `OpenAIProvider` directly.**
Smallest diff, but `name` stays `"openai"` while pointing at another service.
`name` reaches traces and logs; a run against OpenRouter that reports itself as
OpenAI makes cost attribution and debugging misleading.

`OpenAIProvider`'s observable behaviour is unchanged: same default endpoint, same
`json_object` request, same `OPENAI_PRICING` table, same exported symbols.

Making `baseURL` configurable through `ProviderConfig` also means other
OpenAI-compatible endpoints (Groq, Together, a local vLLM) need no new code —
only configuration.

## Decision 3 — do not send `response_format` through the gateway

This is the decision most likely to be revisited, so the reasoning is recorded in
full.

OpenRouter supports `response_format: { type: "json_schema", json_schema: {
name, strict, schema } }`. Support **varies by the provider serving the model**,
and an unsupported combination **fails with an error rather than degrading** —
so using it safely also means setting `provider: { require_parameters: true }`,
which restricts routing to endpoints that honour it.

**Chosen: send no `response_format`, and rely on the existing prompt + Zod
validation + retry loop.**

The goal is breadth of model support. Requiring structured outputs narrows the
reachable pool to structured-output-capable endpoints — it works _against_ the
thing this change exists to do. yaku's translation schemas are shallow (segment
ids and strings, a review verdict), which is the regime where prompt-plus-
validate reliably succeeds.

**Rejected: always requiring `json_schema`.** Strongest output guarantee, but it
contradicts the objective, and it would need `zod-to-json-schema` as a new
dependency — Zod here is v3, which has no native `z.toJSONSchema()` (that is
Zod 4).

**Rejected: adaptive — attempt `json_schema`, catch the not-supported error, fall
back to prompt-only.** Genuinely the best of both, and the right answer if weak
models later prove to burn budget on retries. It is deferred because it is the
most complex path to implement and test, and because we have no evidence yet
that the simple path fails.

**The cost of being wrong is visible, not silent:** a model that cannot hold the
schema exhausts `parseRetries` and throws a parse error naming the schema. If
that starts happening in practice, adaptive mode is the answer.

## Decision 4 — take the gateway's reported cost over a local pricing table

OpenRouter returns actual cost on every response in `usage.cost`, with
`usage.cost_details.upstream_inference_cost` alongside it. No request parameter
is needed; the older `usage: { include: true }` and
`stream_options: { include_usage: true }` are deprecated and have no effect.

This is strictly better than what `OpenAIProvider` does today. `OPENAI_PRICING`
hardcodes four model ids, and anything else silently falls back to
`{ in: 1.0, out: 4.0 }` per 1M tokens — a guess that `config.budget.maxUsd` then
trips on. Across a gateway serving hundreds of models, a local table is not
maintainable at all.

### Two unresolved issues, both about cost

**`usage.cost` is denominated in credits, not USD.** OpenRouter's documentation
draws that distinction explicitly. `budget.maxUsd` is denominated in dollars.
Until the relationship is confirmed empirically, the provider exposes a
`creditsToUsd` multiplier defaulting to `1.0`, and the default is documented as
an assumption rather than a verified fact. Anyone relying on `maxUsd` for real
spend control should verify it against their own billing before trusting it.

**A missing cost silently disables the budget.** If `usage.cost` is absent — BYOK
routing is the plausible case — `usd` is undefined, `CostTracker` accumulates
`usage.usd ?? 0`, and `maxUsd` never trips. The budget does not fail loudly; it
stops existing.

The allium spec's `StopAtBudget` rule already states that budget enforcement
"requires a provider that reports dollar cost", so the precondition is
acknowledged — but the spec does not say what happens when it is unmet, and
today the answer is "nothing, quietly". The provider therefore surfaces a missing
cost rather than swallowing it, and the gap is recorded in
`docs/allium/drift-notes/`.

> **Amendment, 2026-07-27 — superseded.** The last sentence above ("the gap is
> recorded in `docs/allium/drift-notes/`") is stale. On review the gap was
> revisited and reclassified: it is not merely a pre-existing precondition
> becoming reachable, but a _new, reachable state of a spec'd rule_ —
> `LanguageResult.cost_usd` can now be unmeasured (`null`), which is
> observable directly in the response body via a derived
> `budget_unenforceable` flag. That is exactly the kind of behaviour the
> allium contract is meant to describe, not implementation detail. The gap was
> therefore closed in the spec itself
> (`docs/allium/yaku-core.allium`: `LanguageResult.cost_usd`/
> `budget_unenforceable`, rules `AccumulateReportedCost`,
> `LeaveCostUnmeasured`, and `StopAtBudget`'s new precondition), with the
> drift note (`docs/allium/drift-notes/2026-07-27-budget-without-cost-reporting.md`)
> retained as the historical record of how the gap was found and reasoned
> about, not as the resolution. The engine-side implementation (`CostTracker`,
> `summarize()`/`aggregate()` in `packages/core/src/orchestrator/translate.ts`)
> followed in the same pass.

## Why this is mostly outside the allium contract

`docs/allium/yaku-core.allium` declares its exclusions at the top, and the first
is "Provider internals (OpenAI wire protocol, retry/backoff mechanics)". Surface
transport mechanics — including flag parsing — are likewise called
implementation, not contract.

A new provider behind the same `LLMProvider` interface is therefore provider
internals by the spec's own definition. No entity, rule or invariant changes: the
engine's observable behaviour is identical whether the tokens come from OpenAI
directly or through a gateway.

The one place this brushes the contract is `StopAtBudget`'s cost-reporting
precondition, discussed above. That is a pre-existing gap this change makes
reachable rather than a new behaviour, so it goes to a drift note rather than
into the spec.

> **Amendment, 2026-07-27 — superseded.** This paragraph's framing ("a
> pre-existing gap ... so it goes to a drift note rather than into the spec")
> was revisited and does not hold. The review's argument: making a
> precondition _reachable_ is not itself outside the contract when the
> reachable state has an observable shape the contract must now describe —
> here, `cost_usd` going from "always a number" to "sometimes absent", and a
> new derived `budget_unenforceable` outcome in the response body. That is a
> new reachable state of a spec'd rule (`StopAtBudget`), not provider
> internals, so it belongs in the spec, not only in a drift note. See the
> amendment under Decision 4 above for the resulting spec and engine changes.

## External constraints

- `zod@^3.23.0` — no native JSON Schema emitter; relevant to Decision 3.
- `openai@^4.67.0` — supports `baseURL`; no upgrade required.
- `@yaku/core` has four runtime dependencies. This change adds none.

## Propagated obligations

- The three surfaces stay in lockstep (repo rule 5): a new provider name must be
  reachable identically from CLI, HTTP API and MCP.
- `OPENAI_PRICING` is exported from `@yaku/core` and is public API; the refactor
  must keep the export and its shape.
- Behaviour ships with tests that pin it (repo rule 3), including a test that
  `OpenAIProvider`'s request shape is unchanged by the extraction.
