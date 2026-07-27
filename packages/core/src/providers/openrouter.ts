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
