import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./routes.js";
import {
  createProvider,
  createTranslationMemory,
  type TranslateDeps,
} from "@yaku/core";

export { createApp } from "./routes.js";

export function createServer(deps?: Partial<TranslateDeps>) {
  const resolved: TranslateDeps = {
    provider:
      deps?.provider ??
      createProvider({
        provider: process.env.YAKU_PROVIDER ?? "openai",
        baseURL: process.env.YAKU_BASE_URL,
      }),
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
