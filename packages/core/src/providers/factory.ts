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
