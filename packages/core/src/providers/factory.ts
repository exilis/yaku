import type { LLMProvider } from "./types.js";
import { OpenAIProvider } from "./openai.js";
import { OpenRouterProvider } from "./openrouter.js";
import { OpenAICompatibleProvider, noCost } from "./openai-compatible.js";
import { MockProvider } from "./mock.js";

export interface ProviderConfig {
  provider: string;
  apiKey?: string;
  /** Required by `openai-compatible`; rejected for the named providers
   *  (`openai`, `openrouter`, `mock`), which each have a fixed endpoint —
   *  silently ignoring a supplied endpoint would send the request (and the
   *  key) to the wrong place with no indication to the caller. */
  baseURL?: string;
  /**
   * Explicit escape hatch for `openai-compatible` only: allow constructing
   * the provider with no API key at all, for a genuinely keyless endpoint
   * (e.g. a local vLLM). Without this, a missing key throws rather than
   * silently sending an empty/absent credential.
   */
  allowNoApiKey?: boolean;
}

function rejectBaseURL(provider: string, cfg: ProviderConfig): void {
  if (cfg.baseURL) {
    throw new Error(
      `provider '${provider}' has a fixed endpoint; --base-url ("${cfg.baseURL}") is not supported for it`,
    );
  }
}

export function createProvider(cfg: ProviderConfig): LLMProvider {
  switch (cfg.provider) {
    case "openai":
      rejectBaseURL("openai", cfg);
      return new OpenAIProvider({ apiKey: cfg.apiKey });
    case "openrouter":
      rejectBaseURL("openrouter", cfg);
      return new OpenRouterProvider({ apiKey: cfg.apiKey });
    case "openai-compatible": {
      // Any other OpenAI-compatible endpoint — Groq, Together, a local vLLM —
      // reachable by configuration rather than by adding a case per vendor.
      if (!cfg.baseURL) {
        throw new Error(
          "provider 'openai-compatible' requires a baseURL (e.g. https://api.groq.com/openai/v1)",
        );
      }
      // This provider has no vendor-specific env var of its own by default —
      // YAKU_API_KEY is the convention, consistent with this repo's other
      // YAKU_-prefixed env vars (YAKU_PROVIDER, YAKU_BASE_URL, ...). It must
      // never fall back to OPENAI_API_KEY: that would silently send a
      // credential meant for OpenAI to an arbitrary caller-supplied URL.
      const apiKey = cfg.apiKey ?? process.env.YAKU_API_KEY;
      if (!apiKey && !cfg.allowNoApiKey) {
        throw new Error(
          "provider 'openai-compatible' requires an API key: set YAKU_API_KEY, " +
            "pass apiKey, or set allowNoApiKey (--allow-no-api-key) to explicitly " +
            "opt into a keyless endpoint (e.g. a local vLLM)",
        );
      }
      return new OpenAICompatibleProvider({
        name: "openai-compatible",
        baseURL: cfg.baseURL,
        apiKey: apiKey ?? "",
        // No pricing table and no reported cost: usd stays undefined, so
        // config.budget.maxUsd cannot be enforced against these endpoints.
        // OpenAICompatibleProvider warns once per instance when usd is
        // absent, so that gap is surfaced at runtime rather than silent.
        costOf: noCost,
      });
    }
    case "mock":
      // Test/smoke provider — returns no scripted responses, so it throws on use.
      // Useful for validating wiring (schema validation, CLI plumbing) without an API key.
      rejectBaseURL("mock", cfg);
      return new MockProvider({});
    default:
      throw new Error(`unknown provider: ${cfg.provider}`);
  }
}
