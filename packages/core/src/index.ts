// Schemas & types (the I/O contract)
export * from "./schemas/index.js";

// Engine
export { translate } from "./orchestrator/translate.js";
export type { TranslateDeps } from "./orchestrator/translate.js";
export { translateBatch } from "./batch/runner.js";
export { DEFAULT_TEMPLATES, resolveTemplates } from "./orchestrator/prompts.js";
export type {
  PromptTemplates,
  PromptTemplateOverrides,
} from "./orchestrator/prompts.js";

// Trace types (attached to responses when config.trace != "none")
export type {
  StopReason,
  IterationTrace,
  GroupTraceJSON,
  DocumentTrace,
} from "./trace/trace.js";

// Providers
export type {
  LLMProvider,
  EmbeddingProvider,
  TokenUsage,
} from "./providers/types.js";
export { MockProvider } from "./providers/mock.js";
export { OpenAIProvider, OPENAI_PRICING } from "./providers/openai.js";
export type { OpenAIProviderOptions } from "./providers/openai.js";
export {
  OpenAICompatibleProvider,
  noCost,
} from "./providers/openai-compatible.js";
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
export { createProvider } from "./providers/factory.js";
export type { ProviderConfig } from "./providers/factory.js";

// Translation memory
export type { TranslationMemory, TMEntry, TMMatch } from "./memory/types.js";
export { SqliteTranslationMemory } from "./memory/sqlite.js";
export { PostgresTranslationMemory } from "./memory/postgres.js";
export { createTranslationMemory } from "./memory/factory.js";
export type { MemoryConfig } from "./memory/factory.js";
