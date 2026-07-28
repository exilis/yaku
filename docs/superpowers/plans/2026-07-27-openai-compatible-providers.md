# OpenAI-Compatible Providers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let yaku reach many models by routing through OpenAI-compatible endpoints, starting with OpenRouter, without adding a dependency or changing existing OpenAI behaviour.

**Architecture:** Extract the request/parse/validate/retry loop from `OpenAIProvider` into an `OpenAICompatibleProvider` parameterised by `baseURL`, an optional `responseFormat`, and a pluggable `costOf` strategy. `OpenAIProvider` becomes a thin configuration of it with identical observable behaviour; `OpenRouterProvider` is another, reading real cost from `usage.cost` and sending no `response_format` so it reaches the widest set of models.

**Tech Stack:** TypeScript, pnpm workspaces, `openai@^4.67.0` (already a dependency — supports `baseURL`), `zod@^3.23.0`, vitest. **No new dependencies.**

**Decisions:** `docs/superpowers/specs/2026-07-27-yaku-openai-compatible-providers-decisions.md`
**Drift note:** `docs/allium/drift-notes/2026-07-27-budget-without-cost-reporting.md`

## Global Constraints

- **No new runtime dependencies.** `@yaku/core` has exactly four (`better-sqlite3`, `openai`, `pg`, `zod`) and this change adds none. In particular, do not add `zod-to-json-schema` — Decision 3 rejects the approach that would need it.
- **`OpenAIProvider`'s observable behaviour must not change.** Same default endpoint, same `response_format: { type: "json_object" }`, same `OPENAI_PRICING` table and `FALLBACK_PRICE`, same parse-retry nudge text, same thrown-error message shape.
- **`OPENAI_PRICING` is public API**, exported from `@yaku/core`'s index. Keep the export and its `Record<string, { in: number; out: number }>` shape.
- **Never send `response_format` from `OpenRouterProvider`.** Decision 3: requiring structured outputs would narrow routing to structured-output-capable endpoints, defeating the goal.
- **Never print or log an API key**, in output, in an error message, or in a test fixture.
- **Tests are vitest**, colocated as `<name>.test.ts` beside the source. Use `describe`/`it`/`expect`/`vi`. Inject a fake client through the provider's `client` option — tests must never reach the network.
- **All five checks pass before any commit**, in this order: `pnpm lint && pnpm format:check && pnpm build && pnpm typecheck && pnpm test`. Never weaken a check to make it pass.
- **Test files are typechecked** (`tsconfig.test.json`) — keep them strict-clean.
- **The three surfaces stay in lockstep** (repo rule 5): a provider reachable from the CLI must be equally reachable from the HTTP API and MCP.
- **Do not commit or push** unless the user asks in that session. Report changed files and propose the exact commands instead.
- Repo root: `/home/coder/work/exilis/yaku`.

## File Structure

| File                                                                           | Responsibility                                                                                                                                                                                   |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/core/src/providers/openai-compatible.ts`                             | **New.** The shared loop: build request, call, parse JSON, validate with Zod, retry once with a nudge. Parameterised by name, baseURL, apiKey, optional responseFormat, and a `costOf` strategy. |
| `packages/core/src/providers/openai.ts`                                        | **Rewritten thin.** `OpenAIProvider` = the base configured for OpenAI. `OPENAI_PRICING` and the table-lookup `costOf` stay here.                                                                 |
| `packages/core/src/providers/openrouter.ts`                                    | **New.** `OpenRouterProvider` = the base configured for OpenRouter: gateway baseURL, no responseFormat, cost read from `usage.cost`.                                                             |
| `packages/core/src/providers/factory.ts`                                       | **Modified.** Add `openrouter`; let `ProviderConfig` carry an optional `baseURL` so other compatible endpoints need no code.                                                                     |
| `packages/core/src/index.ts`                                                   | **Modified.** Export the new symbols.                                                                                                                                                            |
| `packages/cli/src/index.ts`, `packages/api/src/index.ts`, `packages/mcp/src/*` | **Modified.** Surface parity for the new provider name and baseURL.                                                                                                                              |

---

### Task 1: Extract the OpenAI-compatible base

**Files:**

- Create: `packages/core/src/providers/openai-compatible.ts`
- Create: `packages/core/src/providers/openai-compatible.test.ts`

**Interfaces:**

- Consumes: `LLMProvider`, `CompleteArgs`, `TokenUsage` from `./types.js`; `withRetry` from `./retry.js`.
- Produces:

  ```ts
  export interface RawUsage {
    prompt_tokens?: number;
    completion_tokens?: number;
    cost?: number;
    [k: string]: unknown;
  }

  export type CostOf = (
    usage: RawUsage | undefined,
    model: string,
  ) => TokenUsage;

  export interface OpenAICompatibleOptions {
    name: string;
    baseURL?: string;
    apiKey?: string;
    client?: Pick<OpenAI, "chat">;
    parseRetries?: number;
    responseFormat?: { type: "json_object" };
    costOf: CostOf;
    extraBody?: Record<string, unknown>;
  }

  export class OpenAICompatibleProvider implements LLMProvider { ... }
  ```

This task creates the base and proves it in isolation. Tasks 2 and 3 re-point the concrete providers at it.

The `costOf` seam is the reason this refactor exists: OpenAI computes dollars from a local table, OpenRouter reads them off the response. Everything else about the two is identical.

- [ ] **Step 1: Write the failing tests**

Create `packages/core/src/providers/openai-compatible.test.ts`:

```ts
import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import type OpenAI from "openai";
import { OpenAICompatibleProvider } from "./openai-compatible.js";

type FakeClient = Pick<OpenAI, "chat">;

const schema = z.object({ translations: z.record(z.string(), z.string()) });

const zeroCost = () => ({ inputTokens: 0, outputTokens: 0 });

function clientReturning(...responses: unknown[]): {
  client: FakeClient;
  create: ReturnType<typeof vi.fn>;
} {
  const create = vi.fn();
  for (const r of responses) create.mockResolvedValueOnce(r);
  return {
    client: { chat: { completions: { create } } } as unknown as FakeClient,
    create,
  };
}

function ok(content: unknown, usage?: Record<string, unknown>) {
  return {
    choices: [{ message: { content: JSON.stringify(content) } }],
    usage: usage ?? { prompt_tokens: 10, completion_tokens: 5 },
  };
}

describe("OpenAICompatibleProvider", () => {
  it("parses a JSON response into the schema", async () => {
    const { client } = clientReturning(ok({ translations: { s1: "やあ" } }));
    const p = new OpenAICompatibleProvider({
      name: "test",
      client,
      costOf: zeroCost,
    });
    const res = await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(res.value).toEqual({ translations: { s1: "やあ" } });
  });

  it("reports its configured name", () => {
    const { client } = clientReturning();
    const p = new OpenAICompatibleProvider({
      name: "gateway",
      client,
      costOf: zeroCost,
    });
    expect(p.name).toBe("gateway");
  });

  it("sends responseFormat only when one is configured", async () => {
    const withFormat = clientReturning(ok({ translations: {} }));
    await new OpenAICompatibleProvider({
      name: "a",
      client: withFormat.client,
      responseFormat: { type: "json_object" },
      costOf: zeroCost,
    }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(withFormat.create.mock.calls[0][0]).toHaveProperty(
      "response_format",
      {
        type: "json_object",
      },
    );

    const without = clientReturning(ok({ translations: {} }));
    await new OpenAICompatibleProvider({
      name: "b",
      client: without.client,
      costOf: zeroCost,
    }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(without.create.mock.calls[0][0]).not.toHaveProperty(
      "response_format",
    );
  });

  it("retries once with a nudge when the first response fails the schema", async () => {
    const { client, create } = clientReturning(
      ok({ wrong: true }),
      ok({ translations: { s1: "ok" } }),
    );
    const p = new OpenAICompatibleProvider({
      name: "test",
      client,
      costOf: zeroCost,
    });
    const res = await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(res.value).toEqual({ translations: { s1: "ok" } });
    expect(create).toHaveBeenCalledTimes(2);
    const second = create.mock.calls[1][0] as {
      messages: { role: string; content: string }[];
    };
    expect(second.messages[1].content).toContain("ONLY valid JSON");
  });

  it("throws naming the schema failure after retries are exhausted", async () => {
    const { client } = clientReturning(ok({ wrong: 1 }), ok({ wrong: 2 }));
    const p = new OpenAICompatibleProvider({
      name: "test",
      client,
      costOf: zeroCost,
    });
    await expect(
      p.complete({
        role: "translator",
        system: "s",
        prompt: "p",
        schema,
        model: "m",
      }),
    ).rejects.toThrow(/failed to parse response into schema/);
  });

  it("delegates cost to costOf, passing the raw usage and model", async () => {
    const { client } = clientReturning(
      ok(
        { translations: {} },
        { prompt_tokens: 7, completion_tokens: 3, cost: 0.5 },
      ),
    );
    const costOf = vi.fn().mockReturnValue({
      inputTokens: 7,
      outputTokens: 3,
      usd: 0.5,
    });
    const p = new OpenAICompatibleProvider({ name: "test", client, costOf });
    const res = await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m-1",
    });
    expect(costOf).toHaveBeenCalledWith(
      { prompt_tokens: 7, completion_tokens: 3, cost: 0.5 },
      "m-1",
    );
    expect(res.usage).toEqual({ inputTokens: 7, outputTokens: 3, usd: 0.5 });
  });

  it("merges extraBody into the request", async () => {
    const { client, create } = clientReturning(ok({ translations: {} }));
    await new OpenAICompatibleProvider({
      name: "test",
      client,
      costOf: zeroCost,
      extraBody: { transforms: ["middle-out"] },
    }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(create.mock.calls[0][0]).toHaveProperty("transforms", [
      "middle-out",
    ]);
  });

  it("passes temperature through, defaulting to 0", async () => {
    const { client, create } = clientReturning(
      ok({ translations: {} }),
      ok({ translations: {} }),
    );
    const p = new OpenAICompatibleProvider({
      name: "t",
      client,
      costOf: zeroCost,
    });
    await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(create.mock.calls[0][0]).toHaveProperty("temperature", 0);
    await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
      temperature: 0.7,
    });
    expect(create.mock.calls[1][0]).toHaveProperty("temperature", 0.7);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run packages/core/src/providers/openai-compatible.test.ts`
Expected: FAIL — cannot resolve `./openai-compatible.js`.

- [ ] **Step 3: Implement the base**

Create `packages/core/src/providers/openai-compatible.ts`:

```ts
import OpenAI from "openai";
import type { LLMProvider, CompleteArgs, TokenUsage } from "./types.js";
import { withRetry } from "./retry.js";

/** The `usage` block as it comes off the wire. OpenAI-compatible gateways add
 *  their own fields — OpenRouter reports a real `cost` — so this stays open. */
export interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  cost?: number;
  [k: string]: unknown;
}

/** How a provider turns wire usage into billable usage. This is the only
 *  behavioural difference between OpenAI and a gateway: OpenAI computes dollars
 *  from a local price table, a gateway reads them off the response. */
export type CostOf = (usage: RawUsage | undefined, model: string) => TokenUsage;

export interface OpenAICompatibleOptions {
  /** Reported as `LLMProvider.name`; reaches traces and logs, so it must
   *  identify the service actually being called. */
  name: string;
  baseURL?: string;
  apiKey?: string;
  client?: Pick<OpenAI, "chat">;
  parseRetries?: number;
  /** Omit to send no `response_format` at all, which maximises the set of
   *  models that will accept the request. */
  responseFormat?: { type: "json_object" };
  costOf: CostOf;
  /** Extra top-level request fields for gateway-specific options. */
  extraBody?: Record<string, unknown>;
}

/**
 * The shared engine for any OpenAI-compatible chat-completions endpoint.
 *
 * Schema conformance is enforced by Zod after the response arrives, not by the
 * API: ask for JSON, validate, and on failure retry once with an explicit
 * instruction. That is what makes this portable across endpoints whose
 * structured-output support varies or is absent.
 */
export class OpenAICompatibleProvider implements LLMProvider {
  name: string;
  private client: Pick<OpenAI, "chat">;
  private parseRetries: number;
  private responseFormat?: { type: "json_object" };
  private costOf: CostOf;
  private extraBody: Record<string, unknown>;

  constructor(opts: OpenAICompatibleOptions) {
    this.name = opts.name;
    this.client =
      opts.client ?? new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseURL });
    this.parseRetries = opts.parseRetries ?? 1;
    this.responseFormat = opts.responseFormat;
    this.costOf = opts.costOf;
    this.extraBody = opts.extraBody ?? {};
  }

  async complete<T>(
    args: CompleteArgs<T>,
  ): Promise<{ value: T; usage: TokenUsage }> {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.parseRetries; attempt++) {
      const res = await withRetry(() =>
        this.client.chat.completions.create({
          model: args.model,
          temperature: args.temperature ?? 0,
          ...(this.responseFormat
            ? { response_format: this.responseFormat }
            : {}),
          ...this.extraBody,
          messages: [
            { role: "system", content: args.system },
            {
              role: "user",
              content:
                attempt === 0
                  ? args.prompt
                  : `${args.prompt}\n\nIMPORTANT: respond with ONLY valid JSON matching the requested schema.`,
            },
          ],
        }),
      );
      const content = res.choices[0]?.message?.content ?? "";
      const usage = this.costOf(res.usage as RawUsage | undefined, args.model);
      try {
        const parsed = args.schema.parse(JSON.parse(content));
        return { value: parsed, usage };
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error(
      `${this.name}: failed to parse response into schema: ${String(lastErr)}`,
      { cause: lastErr },
    );
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run packages/core/src/providers/openai-compatible.test.ts`
Expected: PASS — 8 tests.

- [ ] **Step 5: Run the full gate**

Run: `pnpm lint && pnpm format:check && pnpm build && pnpm typecheck && pnpm test`
Expected: all green. If `format:check` fails, run `pnpm format` and re-run the gate.

- [ ] **Step 6: Report**

Do not commit. Report the files changed and propose:

```bash
git add packages/core/src/providers/openai-compatible.ts \
        packages/core/src/providers/openai-compatible.test.ts
git commit -m "feat(core): extract OpenAI-compatible provider base"
```

---

### Task 2: Re-point OpenAIProvider at the base without changing its behaviour

**Files:**

- Modify: `packages/core/src/providers/openai.ts`
- Modify: `packages/core/src/providers/openai.test.ts` (add characterisation tests; keep every existing test)

**Interfaces:**

- Consumes: `OpenAICompatibleProvider`, `CostOf`, `RawUsage` from `./openai-compatible.js` (Task 1).
- Produces: `OpenAIProvider` (same constructor options as before), `OPENAI_PRICING` (unchanged shape and value).

This is a refactor whose entire success criterion is that nothing observable changes. The existing tests in `openai.test.ts` are the safety net — **do not modify or delete any of them.** Add the new ones alongside.

`OpenAIProvider` must keep accepting its current options object, including `client`, `apiKey`, `parseRetries` and `pricing`, because callers and tests already pass them.

Note the one deliberate difference: the base's error message is prefixed with `this.name`, which for OpenAI is `"openai"`. The old message was prefixed `"OpenAIProvider: "`. Update the existing test's expectation if it pins that exact string — this is a message change, not a behaviour change, and it is worth taking because a gateway must not report itself as OpenAI. Record it in your report.

- [ ] **Step 1: Write the failing characterisation tests**

Append to `packages/core/src/providers/openai.test.ts`:

```ts
describe("OpenAIProvider request shape (characterisation)", () => {
  const schema = z.object({ translations: z.record(z.string(), z.string()) });

  function fake() {
    const create = vi.fn().mockResolvedValue({
      choices: [
        { message: { content: JSON.stringify({ translations: { s1: "x" } }) } },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 1000 },
    });
    return {
      client: { chat: { completions: { create } } } as unknown as Pick<
        OpenAI,
        "chat"
      >,
      create,
    };
  }

  it("still sends response_format json_object", async () => {
    const { client, create } = fake();
    await new OpenAIProvider({ client }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "gpt-4o-mini",
    });
    expect(create.mock.calls[0][0]).toHaveProperty("response_format", {
      type: "json_object",
    });
  });

  it("is named openai", () => {
    expect(new OpenAIProvider({ client: fake().client }).name).toBe("openai");
  });

  it("prices a known model from the built-in table", async () => {
    const { client } = fake();
    const res = await new OpenAIProvider({ client }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "gpt-4o-mini",
    });
    // 1000 in + 1000 out at 0.15 / 0.60 per 1M
    expect(res.usage.usd).toBeCloseTo(0.00015 + 0.0006, 10);
  });

  it("falls back to the default price for an unknown model", async () => {
    const { client } = fake();
    const res = await new OpenAIProvider({ client }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "not-in-the-table",
    });
    // fallback is 1.0 / 4.0 per 1M
    expect(res.usage.usd).toBeCloseTo(0.001 + 0.004, 10);
  });

  it("honours a caller-supplied pricing override", async () => {
    const { client } = fake();
    const res = await new OpenAIProvider({
      client,
      pricing: { "gpt-4o-mini": { in: 100, out: 200 } },
    }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "gpt-4o-mini",
    });
    expect(res.usage.usd).toBeCloseTo(0.1 + 0.2, 10);
  });

  it("reports token counts from the response", async () => {
    const { client } = fake();
    const res = await new OpenAIProvider({ client }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "gpt-4o-mini",
    });
    expect(res.usage.inputTokens).toBe(1000);
    expect(res.usage.outputTokens).toBe(1000);
  });

  it("treats missing usage as zero tokens rather than throwing", async () => {
    const create = vi.fn().mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ translations: {} }) } }],
    });
    const client = {
      chat: { completions: { create } },
    } as unknown as Pick<OpenAI, "chat">;
    const res = await new OpenAIProvider({ client }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "gpt-4o-mini",
    });
    expect(res.usage.inputTokens).toBe(0);
    expect(res.usage.outputTokens).toBe(0);
  });
});
```

- [ ] **Step 2: Run to verify the new tests pass against the CURRENT implementation**

Run: `pnpm vitest run packages/core/src/providers/openai.test.ts`
Expected: PASS — these characterise behaviour that already exists. If any fails now, the test is wrong; fix the test, not the provider.

This ordering is deliberate: the tests must be green _before_ the refactor so that a break afterwards is unambiguously the refactor's fault.

- [ ] **Step 3: Rewrite openai.ts on top of the base**

Replace the body of `packages/core/src/providers/openai.ts`:

```ts
import type OpenAI from "openai";
import type { LLMProvider, CompleteArgs, TokenUsage } from "./types.js";
import {
  OpenAICompatibleProvider,
  type CostOf,
  type RawUsage,
} from "./openai-compatible.js";

/** USD per 1M tokens, used to attribute a dollar cost to each call so that
 *  `config.budget.maxUsd` can actually trip. Extend/override via options. */
export const OPENAI_PRICING: Record<string, { in: number; out: number }> = {
  "gpt-4o-mini": { in: 0.15, out: 0.6 },
  "gpt-4o": { in: 2.5, out: 10 },
  "gpt-4.1-mini": { in: 0.4, out: 1.6 },
  "gpt-4.1": { in: 2.0, out: 8.0 },
};

/** Price used when a model id is not in the table (conservative-ish default). */
const FALLBACK_PRICE = { in: 1.0, out: 4.0 };

export interface OpenAIProviderOptions {
  client?: Pick<OpenAI, "chat">;
  apiKey?: string;
  parseRetries?: number;
  /** Override/extend the built-in USD-per-1M-token pricing table. */
  pricing?: Record<string, { in: number; out: number }>;
}

/** Dollars from a local table. OpenAI does not return a cost, so it is
 *  estimated — an unknown model id silently takes FALLBACK_PRICE. */
function tablePricing(
  pricing: Record<string, { in: number; out: number }>,
): CostOf {
  return (usage: RawUsage | undefined, model: string): TokenUsage => {
    const inputTokens = usage?.prompt_tokens ?? 0;
    const outputTokens = usage?.completion_tokens ?? 0;
    const price = pricing[model] ?? FALLBACK_PRICE;
    return {
      inputTokens,
      outputTokens,
      usd: (inputTokens / 1e6) * price.in + (outputTokens / 1e6) * price.out,
    };
  };
}

export class OpenAIProvider implements LLMProvider {
  name = "openai";
  private inner: OpenAICompatibleProvider;

  constructor(opts: OpenAIProviderOptions = {}) {
    this.inner = new OpenAICompatibleProvider({
      name: "openai",
      apiKey: opts.apiKey ?? process.env.OPENAI_API_KEY,
      client: opts.client,
      parseRetries: opts.parseRetries,
      responseFormat: { type: "json_object" },
      costOf: tablePricing({ ...OPENAI_PRICING, ...opts.pricing }),
    });
  }

  complete<T>(args: CompleteArgs<T>): Promise<{ value: T; usage: TokenUsage }> {
    return this.inner.complete(args);
  }
}
```

- [ ] **Step 4: Run the whole provider suite**

Run: `pnpm vitest run packages/core/src/providers`
Expected: PASS. Every pre-existing `openai.test.ts` test must still pass. If one fails on the thrown-error message prefix, update that single expectation and note it in your report; any other failure means the refactor changed behaviour and must be fixed rather than accommodated.

- [ ] **Step 5: Run the full gate**

Run: `pnpm lint && pnpm format:check && pnpm build && pnpm typecheck && pnpm test`
Expected: all green.

- [ ] **Step 6: Report**

Do not commit. Propose:

```bash
git add packages/core/src/providers/openai.ts packages/core/src/providers/openai.test.ts
git commit -m "refactor(core): build OpenAIProvider on the compatible base"
```

---

### Task 3: The OpenRouter provider

**Files:**

- Create: `packages/core/src/providers/openrouter.ts`
- Create: `packages/core/src/providers/openrouter.test.ts`

**Interfaces:**

- Consumes: `OpenAICompatibleProvider` and the `RawUsage` type from `./openai-compatible.js`; `TokenUsage` from `./types.js`. The cost strategy is written inline rather than imported as `CostOf`, so do not add that import — eslint will flag it unused.
- Produces: `OpenRouterProvider`, `OPENROUTER_BASE_URL`.

Two facts about OpenRouter drive this task, both verified from its documentation:

**Cost comes back on every response**, in `usage.cost`, with
`usage.cost_details.upstream_inference_cost` alongside. No request parameter
enables it — the older `usage: { include: true }` is deprecated and has no
effect. This is better than a local table, which cannot cover a gateway serving
hundreds of models.

**`usage.cost` is denominated in credits, not USD**, a distinction OpenRouter's
documentation draws explicitly. `config.budget.maxUsd` is denominated in
dollars. Until the relationship is confirmed against real billing, the provider
takes a `creditsToUsd` multiplier defaulting to `1.0`, and that default is
documented as an assumption rather than a verified fact.

**When cost is missing, say so.** If `usage.cost` is absent, `usd` is left
undefined — and an undefined `usd` means `CostTracker` accumulates zero and
`maxUsd` never trips, so a user who set a budget silently has none. The provider
must not paper over this with a guessed price; it emits a one-time warning naming
the model, so the condition is visible. See
`docs/allium/drift-notes/2026-07-27-budget-without-cost-reporting.md`.

- [ ] **Step 1: Write the failing tests**

Create `packages/core/src/providers/openrouter.test.ts`:

```ts
import { describe, it, expect, vi, afterEach } from "vitest";
import { z } from "zod";
import type OpenAI from "openai";
import { OpenRouterProvider, OPENROUTER_BASE_URL } from "./openrouter.js";

const schema = z.object({ translations: z.record(z.string(), z.string()) });

function fake(usage?: Record<string, unknown>) {
  const create = vi.fn().mockResolvedValue({
    choices: [
      { message: { content: JSON.stringify({ translations: { s1: "x" } }) } },
    ],
    usage,
  });
  return {
    client: { chat: { completions: { create } } } as unknown as Pick<
      OpenAI,
      "chat"
    >,
    create,
  };
}

const call = {
  role: "translator" as const,
  system: "s",
  prompt: "p",
  schema,
  model: "anthropic/claude-sonnet-latest",
};

afterEach(() => vi.restoreAllMocks());

describe("OpenRouterProvider", () => {
  it("is named openrouter", () => {
    expect(new OpenRouterProvider({ client: fake().client }).name).toBe(
      "openrouter",
    );
  });

  it("exposes the gateway base url", () => {
    expect(OPENROUTER_BASE_URL).toBe("https://openrouter.ai/api/v1");
  });

  it("never sends response_format", async () => {
    const { client, create } = fake({ prompt_tokens: 1, completion_tokens: 1 });
    await new OpenRouterProvider({ client }).complete(call);
    expect(create.mock.calls[0][0]).not.toHaveProperty("response_format");
  });

  it("takes the reported cost as usd", async () => {
    const { client } = fake({
      prompt_tokens: 100,
      completion_tokens: 50,
      cost: 0.0234,
    });
    const res = await new OpenRouterProvider({ client }).complete(call);
    expect(res.usage.usd).toBeCloseTo(0.0234, 10);
    expect(res.usage.inputTokens).toBe(100);
    expect(res.usage.outputTokens).toBe(50);
  });

  it("applies the creditsToUsd multiplier", async () => {
    const { client } = fake({
      prompt_tokens: 1,
      completion_tokens: 1,
      cost: 2,
    });
    const res = await new OpenRouterProvider({
      client,
      creditsToUsd: 0.5,
    }).complete(call);
    expect(res.usage.usd).toBeCloseTo(1, 10);
  });

  it("leaves usd undefined and warns when cost is absent", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = fake({ prompt_tokens: 5, completion_tokens: 5 });
    const res = await new OpenRouterProvider({ client }).complete(call);
    expect(res.usage.usd).toBeUndefined();
    expect(res.usage.inputTokens).toBe(5);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(
      "anthropic/claude-sonnet-latest",
    );
  });

  it("warns only once even across several cost-less calls", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = fake({ prompt_tokens: 1, completion_tokens: 1 });
    const p = new OpenRouterProvider({ client });
    await p.complete(call);
    await p.complete(call);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("still parses the response into the schema", async () => {
    const { client } = fake({
      prompt_tokens: 1,
      completion_tokens: 1,
      cost: 0,
    });
    const res = await new OpenRouterProvider({ client }).complete(call);
    expect(res.value).toEqual({ translations: { s1: "x" } });
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run packages/core/src/providers/openrouter.test.ts`
Expected: FAIL — cannot resolve `./openrouter.js`.

- [ ] **Step 3: Implement the provider**

Create `packages/core/src/providers/openrouter.ts`:

```ts
import type OpenAI from "openai";
import type { LLMProvider, CompleteArgs, TokenUsage } from "./types.js";
import {
  OpenAICompatibleProvider,
  type RawUsage,
} from "./openai-compatible.js";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export interface OpenRouterProviderOptions {
  client?: Pick<OpenAI, "chat">;
  apiKey?: string;
  parseRetries?: number;
  /**
   * OpenRouter reports `usage.cost` in credits, which its documentation
   * distinguishes from USD. `config.budget.maxUsd` is in dollars. This
   * multiplier bridges the two; the default of 1.0 is an ASSUMPTION, not a
   * verified rate. Confirm against your own billing before relying on
   * `maxUsd` for real spend control.
   */
  creditsToUsd?: number;
  /** Extra top-level request fields, e.g. provider routing preferences. */
  extraBody?: Record<string, unknown>;
}

/**
 * Reaches many models through OpenRouter's OpenAI-compatible endpoint.
 *
 * No `response_format` is sent. OpenRouter supports `json_schema`, but support
 * varies by the provider serving a model and an unsupported combination fails
 * outright — using it safely means restricting routing to structured-output
 * capable endpoints, which works against the reason for using a gateway. Schema
 * conformance is enforced by Zod plus the base's retry, as it already is for
 * OpenAI.
 */
export class OpenRouterProvider implements LLMProvider {
  name = "openrouter";
  private inner: OpenAICompatibleProvider;
  private warnedNoCost = false;

  constructor(opts: OpenRouterProviderOptions = {}) {
    const creditsToUsd = opts.creditsToUsd ?? 1.0;
    this.inner = new OpenAICompatibleProvider({
      name: "openrouter",
      baseURL: OPENROUTER_BASE_URL,
      apiKey: opts.apiKey ?? process.env.OPENROUTER_API_KEY,
      client: opts.client,
      parseRetries: opts.parseRetries,
      // No responseFormat, deliberately — see the class docstring.
      extraBody: opts.extraBody,
      costOf: (usage: RawUsage | undefined, model: string): TokenUsage => {
        const inputTokens = usage?.prompt_tokens ?? 0;
        const outputTokens = usage?.completion_tokens ?? 0;
        if (typeof usage?.cost !== "number") {
          // Leaving usd undefined makes the budget silently inert, so say so
          // rather than substituting a guess that would trip maxUsd wrongly.
          if (!this.warnedNoCost) {
            this.warnedNoCost = true;
            console.warn(
              `openrouter: no cost reported for model "${model}"; ` +
                "config.budget.maxUsd cannot be enforced for these calls",
            );
          }
          return { inputTokens, outputTokens };
        }
        return {
          inputTokens,
          outputTokens,
          usd: usage.cost * creditsToUsd,
        };
      },
    });
  }

  complete<T>(args: CompleteArgs<T>): Promise<{ value: T; usage: TokenUsage }> {
    return this.inner.complete(args);
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run packages/core/src/providers/openrouter.test.ts`
Expected: PASS — 8 tests.

- [ ] **Step 5: Run the full gate**

Run: `pnpm lint && pnpm format:check && pnpm build && pnpm typecheck && pnpm test`
Expected: all green.

- [ ] **Step 6: Report**

Do not commit. Propose:

```bash
git add packages/core/src/providers/openrouter.ts packages/core/src/providers/openrouter.test.ts
git commit -m "feat(core): add OpenRouter gateway provider"
```

---

### Task 4: Wire the factory, the exports, and all three surfaces

**Files:**

- Modify: `packages/core/src/providers/factory.ts`
- Create: `packages/core/src/providers/factory.test.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `packages/cli/src/index.ts`
- Modify: `packages/api/src/index.ts`
- Modify: `packages/mcp/src/` (whichever module constructs the provider — find it)
- Modify: `README.md`

**Interfaces:**

- Consumes: `OpenAIProvider` (Task 2), `OpenRouterProvider` (Task 3).
- Produces: `createProvider(cfg)` accepting `{ provider, apiKey?, baseURL? }`.

Repo rule 5 binds this task: CLI, HTTP API and MCP are thin wrappers over the
same contract, and a change in one must be applied to all three. Before you
start, find every call site of `createProvider` across the workspace and treat
that list as your checklist.

The `baseURL` passthrough is what makes other OpenAI-compatible endpoints —
Groq, Together, a local vLLM — reachable by configuration alone, with no further
code. Build it as a generic `openai-compatible` provider name that requires a
`baseURL`, rather than adding a named case per vendor.

- [ ] **Step 1: Write the failing tests**

Create `packages/core/src/providers/factory.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { createProvider } from "./factory.js";

describe("createProvider", () => {
  it("builds an openai provider", () => {
    expect(createProvider({ provider: "openai" }).name).toBe("openai");
  });

  it("builds an openrouter provider", () => {
    expect(createProvider({ provider: "openrouter" }).name).toBe("openrouter");
  });

  it("builds the mock provider", () => {
    expect(createProvider({ provider: "mock" }).name).toBe("mock");
  });

  it("builds a generic compatible provider against a supplied baseURL", () => {
    const p = createProvider({
      provider: "openai-compatible",
      baseURL: "https://api.groq.com/openai/v1",
    });
    expect(p.name).toBe("openai-compatible");
  });

  it("refuses a generic compatible provider with no baseURL", () => {
    expect(() => createProvider({ provider: "openai-compatible" })).toThrow(
      /baseURL/,
    );
  });

  it("names the offending value on an unknown provider", () => {
    expect(() => createProvider({ provider: "nope" })).toThrow(/nope/);
  });
});
```

- [ ] **Step 2: Run to verify the new cases fail**

Run: `pnpm vitest run packages/core/src/providers/factory.test.ts`
Expected: FAIL on the openrouter and openai-compatible cases.

- [ ] **Step 3: Extend the factory**

Replace `packages/core/src/providers/factory.ts`:

```ts
import type { LLMProvider } from "./types.js";
import { OpenAIProvider } from "./openai.js";
import { OpenRouterProvider } from "./openrouter.js";
import { OpenAICompatibleProvider } from "./openai-compatible.js";
import { MockProvider } from "./mock.js";

export interface ProviderConfig {
  provider: string;
  apiKey?: string;
  /** Required by `openai-compatible`; ignored by the named providers, which
   *  each know their own endpoint. */
  baseURL?: string;
}

export function createProvider(cfg: ProviderConfig): LLMProvider {
  switch (cfg.provider) {
    case "openai":
      return new OpenAIProvider({ apiKey: cfg.apiKey });
    case "openrouter":
      return new OpenRouterProvider({ apiKey: cfg.apiKey });
    case "openai-compatible": {
      // Any other OpenAI-compatible endpoint — Groq, Together, a local vLLM —
      // reachable by configuration rather than by adding a case per vendor.
      if (!cfg.baseURL) {
        throw new Error(
          "provider 'openai-compatible' requires a baseURL (e.g. https://api.groq.com/openai/v1)",
        );
      }
      return new OpenAICompatibleProvider({
        name: "openai-compatible",
        baseURL: cfg.baseURL,
        apiKey: cfg.apiKey,
        // No pricing table and no reported cost: usd stays undefined, so
        // config.budget.maxUsd cannot be enforced against these endpoints.
        costOf: (usage) => ({
          inputTokens: usage?.prompt_tokens ?? 0,
          outputTokens: usage?.completion_tokens ?? 0,
        }),
      });
    }
    case "mock":
      // Test/smoke provider — returns no scripted responses, so it throws on use.
      // Useful for validating wiring (schema validation, CLI plumbing) without an API key.
      return new MockProvider({});
    default:
      throw new Error(`unknown provider: ${cfg.provider}`);
  }
}
```

- [ ] **Step 4: Export the new symbols**

In `packages/core/src/index.ts`, alongside the existing provider exports, add:

```ts
export { OpenAICompatibleProvider } from "./providers/openai-compatible.js";
export type {
  OpenAICompatibleOptions,
  CostOf,
  RawUsage,
} from "./providers/openai-compatible.js";
export {
  OpenRouterProvider,
  OPENROUTER_BASE_URL,
} from "./providers/openrouter.js";
export type { OpenRouterProviderOptions } from "./providers/openrouter.js";
```

- [ ] **Step 5: Bring all three surfaces to parity**

Find every `createProvider` call site:

```bash
grep -rn "createProvider" packages/*/src --include="*.ts" | grep -v "\.test\."
```

For each surface, allow the provider name and an optional base URL to be
supplied, following that surface's existing convention:

- **CLI** (`packages/cli/src/index.ts`): the `--provider <name>` option already
  exists and needs no change to accept `openrouter`. Add `--base-url <url>` and
  pass it through as `baseURL`. Update the option's help text to name the
  supported values.
- **HTTP API** (`packages/api/src/index.ts`): reads `process.env.YAKU_PROVIDER`.
  Add `process.env.YAKU_BASE_URL` alongside it, passed as `baseURL`.
- **MCP** (`packages/mcp/src/`): apply the same pair, following whatever
  configuration mechanism that surface already uses.

Do not invent a new configuration mechanism for any surface. Match what is there.

- [ ] **Step 6: Update the README**

`README.md`'s CLI section shows `--provider openai`. Add a short subsection
documenting the provider names — `openai`, `openrouter`, `openai-compatible`
(with `--base-url`), `mock` — the environment variable each reads for its key
(`OPENAI_API_KEY`, `OPENROUTER_API_KEY`), and one sentence stating that
`config.budget.maxUsd` is enforceable only for providers that report cost, which
today means `openai` (estimated from a table) and `openrouter` (reported).

- [ ] **Step 7: Run the full gate**

Run: `pnpm lint && pnpm format:check && pnpm build && pnpm typecheck && pnpm test`
Expected: all green.

- [ ] **Step 8: Spec consistency check**

Run: `allium check docs/allium`
Expected: zero error-severity findings. This change is provider-internal by the
spec's own exclusions, so no rule should need editing — if `allium check`
disagrees, stop and report rather than editing the spec to suit the code.

- [ ] **Step 9: Report**

Do not commit. Propose:

```bash
git add packages/core/src/providers/factory.ts \
        packages/core/src/providers/factory.test.ts \
        packages/core/src/index.ts \
        packages/cli/src/index.ts packages/api/src/index.ts packages/mcp/src \
        README.md
git commit -m "feat: expose openrouter and generic compatible providers on all surfaces"
```

---

## Out of scope, deliberately

**Per-role providers.** `ModelRefSchema` carries a `provider` field that the
runtime never reads; `createProvider` is called once and one instance is threaded
through the engine. A gateway sidesteps this for the common case, since one
instance serves many models by id. Closing the gap properly means constructing a
provider per role and is its own change.

**Adaptive structured output.** Decision 3 defers attempting `json_schema` with a
fallback to prompt-only. Revisit if weak models are seen exhausting
`parseRetries` in practice.

**The budget's silent failure when cost is unreported.** Pre-existing, recorded in
`docs/allium/drift-notes/2026-07-27-budget-without-cost-reporting.md`, and a
contract change rather than a provider change.
