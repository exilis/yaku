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

  constructor(opts: OpenRouterProviderOptions = {}) {
    // Resolve OPENROUTER_API_KEY explicitly — never OPENAI_API_KEY. A user
    // who exports OPENAI_API_KEY (the README's own examples tell them to)
    // and forgets OPENROUTER_API_KEY must get a clear error naming the right
    // variable, not have their OpenAI credential silently sent to OpenRouter.
    // A test double (`opts.client`) bypasses the SDK entirely, so no key is
    // required then.
    const apiKey = opts.apiKey ?? process.env.OPENROUTER_API_KEY;
    if (!opts.client && !apiKey) {
      throw new Error(
        "openrouter: OPENROUTER_API_KEY environment variable is missing or " +
          "empty; set it or pass apiKey explicitly",
      );
    }
    const creditsToUsd = opts.creditsToUsd ?? 1.0;
    this.inner = new OpenAICompatibleProvider({
      name: "openrouter",
      baseURL: OPENROUTER_BASE_URL,
      apiKey,
      client: opts.client,
      parseRetries: opts.parseRetries,
      // No responseFormat, deliberately — see the class docstring.
      extraBody: opts.extraBody,
      // Missing-cost warning lives in the base (OpenAICompatibleProvider),
      // keyed off `usd` being undefined, so it applies here too.
      costOf: (usage: RawUsage | undefined): TokenUsage => {
        const inputTokens = usage?.prompt_tokens ?? 0;
        const outputTokens = usage?.completion_tokens ?? 0;
        if (typeof usage?.cost !== "number") {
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
