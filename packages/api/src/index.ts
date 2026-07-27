import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./routes.js";
import {
  createProvider,
  createTranslationMemory,
  type ProviderConfig,
  type TranslateDeps,
} from "@yaku/core";

export { createApp } from "./routes.js";

/**
 * Maps process env vars to `createProvider`'s `ProviderConfig`. Pulled out
 * so this env-to-config wiring — in particular that `YAKU_BASE_URL` and the
 * `YAKU_ALLOW_NO_API_KEY` escape hatch actually reach `createProvider` — is
 * unit-testable without spinning up the server (deleting `baseURL:
 * process.env.YAKU_BASE_URL` here previously left the suite fully green).
 */
export function resolveProviderConfig(
  env: NodeJS.ProcessEnv = process.env,
): ProviderConfig {
  return {
    provider: env.YAKU_PROVIDER ?? "openai",
    baseURL: env.YAKU_BASE_URL,
    allowNoApiKey:
      env.YAKU_ALLOW_NO_API_KEY === "1" || env.YAKU_ALLOW_NO_API_KEY === "true",
  };
}

export function createServer(deps?: Partial<TranslateDeps>) {
  const resolved: TranslateDeps = {
    provider: deps?.provider ?? createProvider(resolveProviderConfig()),
    tm:
      deps?.tm ??
      createTranslationMemory({
        backend: "sqlite",
        path: process.env.YAKU_TM_PATH ?? "yaku-tm.sqlite",
      }),
  };
  return createApp(resolved, { profileBase: process.env.YAKU_PROFILE_BASE });
}

// Run directly: node dist/index.js
// pathToFileURL handles spaces/percent-chars in paths that a naive
// `file://${argv[1]}` string comparison would miss.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const app = createServer();
  const port = Number(process.env.PORT ?? 3000);
  serve({ fetch: app.fetch, port });
  console.log(`yaku API listening on :${port}`);
}
