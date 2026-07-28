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
    const apiKey = opts.apiKey ?? process.env.OPENAI_API_KEY;
    // Resolve and validate explicitly rather than letting the `openai` SDK's
    // own `OPENAI_API_KEY` fallback fire: that fallback is exactly the
    // mechanism that made it possible for a different provider to silently
    // inherit this key (see OpenAICompatibleProvider). A test double
    // (`opts.client`) bypasses the SDK entirely, so no key is required then.
    if (!opts.client && !apiKey) {
      throw new Error(
        "openai: OPENAI_API_KEY environment variable is missing or empty; " +
          "set it or pass apiKey explicitly",
      );
    }
    this.inner = new OpenAICompatibleProvider({
      name: "openai",
      apiKey,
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
