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

/** A `CostOf` that never reports a dollar cost — for endpoints with no local
 *  pricing table and no reported cost (the generic `openai-compatible`
 *  provider). Leaving `usd` undefined triggers the base's missing-cost
 *  warning rather than a value being silently substituted. */
export const noCost: CostOf = (usage) => ({
  inputTokens: usage?.prompt_tokens ?? 0,
  outputTokens: usage?.completion_tokens ?? 0,
});

export interface OpenAICompatibleOptions {
  /** Reported as `LLMProvider.name`; reaches traces and logs, so it must
   *  identify the service actually being called. */
  name: string;
  baseURL?: string;
  /**
   * The credential for this endpoint, already resolved by the caller — this
   * base never reads any environment variable itself. Omit only for a
   * deliberate keyless endpoint (e.g. a local vLLM); `undefined` is treated
   * as "no key" (mapped to `""`) rather than being passed through to the
   * `openai` SDK, whose constructor falls back to reading `OPENAI_API_KEY`
   * from the environment when its `apiKey` option is `undefined`. Letting
   * that fallback fire here would silently send a credential meant for
   * OpenAI to whatever `baseURL` this instance is configured with — that is
   * exactly the bug this option's handling exists to prevent.
   */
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
  private warnedNoCost = false;

  constructor(opts: OpenAICompatibleOptions) {
    this.name = opts.name;
    // `opts.apiKey ?? ""` is deliberate: passing `undefined` to `new OpenAI()`
    // makes the SDK fall back to reading `OPENAI_API_KEY` from the
    // environment, which is never correct for a non-OpenAI endpoint. An
    // explicit empty string is a real (defined) value, so that fallback can
    // never fire — the caller resolving no key is indistinguishable, on the
    // wire, from a deliberately keyless endpoint, which is exactly what we
    // want by construction.
    this.client =
      opts.client ??
      new OpenAI({ apiKey: opts.apiKey ?? "", baseURL: opts.baseURL });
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
          // extraBody first: model/temperature/response_format below always
          // win over a caller-supplied extraBody field of the same name,
          // rather than the reverse.
          ...this.extraBody,
          model: args.model,
          temperature: args.temperature ?? 0,
          ...(this.responseFormat
            ? { response_format: this.responseFormat }
            : {}),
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
      // A missing `usd` makes config.budget.maxUsd silently inert (Task 3's
      // guarantee) — every provider built on this base inherits the warning
      // rather than each one having to remember to add it.
      if (usage.usd === undefined && !this.warnedNoCost) {
        this.warnedNoCost = true;
        console.warn(
          `${this.name}: no cost reported for model "${args.model}"; ` +
            "config.budget.maxUsd cannot be enforced for these calls",
        );
      }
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
