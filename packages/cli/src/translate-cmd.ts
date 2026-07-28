import {
  translate,
  TranslationRequestSchema,
  type ProviderConfig,
  type TranslateDeps,
  type TranslationResponse,
} from "@yaku/core";

/** Pure handler: validate request, run translate. Surface-agnostic for testing. */
export async function runTranslate(
  rawRequest: unknown,
  deps: TranslateDeps,
): Promise<TranslationResponse> {
  const request = TranslationRequestSchema.parse(rawRequest);
  return translate(request, deps);
}

export interface CliProviderOpts {
  provider: string;
  baseUrl?: string;
  allowNoApiKey?: boolean;
}

/**
 * Maps parsed CLI flags to `createProvider`'s `ProviderConfig`. Pulled out of
 * `index.ts`'s inline `.action()` (which is otherwise untestable, same reason
 * `runTranslate` was extracted) so that the flag-to-config wiring — in
 * particular that `--base-url` and `--allow-no-api-key` actually reach
 * `createProvider` — is unit-testable without constructing a real provider
 * or an API key.
 */
export function resolveProviderConfig(opts: CliProviderOpts): ProviderConfig {
  return {
    provider: opts.provider,
    baseURL: opts.baseUrl,
    allowNoApiKey: opts.allowNoApiKey,
  };
}
