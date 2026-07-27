#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  translate,
  TranslationRequestSchema,
  createProvider,
  createTranslationMemory,
  type ProviderConfig,
  type TranslateDeps,
  type TranslationRequest,
} from "@yaku/core";

export interface ToolContent {
  content: Array<{ type: "text"; text: string }>;
}

/**
 * Maps process env vars to `createProvider`'s `ProviderConfig`. Pulled out
 * so this env-to-config wiring — in particular that `YAKU_BASE_URL` and the
 * `YAKU_ALLOW_NO_API_KEY` escape hatch actually reach `createProvider` — is
 * unit-testable without spinning up the MCP transport (deleting `baseURL:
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

/** Pure translate handler — testable without spinning up the MCP transport. */
export function makeTranslateHandler(
  deps: TranslateDeps,
  profileBase?: string,
) {
  return async (raw: unknown): Promise<ToolContent> => {
    // Validate the raw input first (reject garbage early), but merge the
    // profile over the RAW value: parsing materializes nested Zod defaults
    // (e.g. tm.fuzzyThreshold), which would clobber the profile's tuned
    // values in the merge. Only fields the caller actually sent should win.
    let request: TranslationRequest = TranslationRequestSchema.parse(raw);
    if (profileBase) {
      const { applyProfile } = await import("@yaku/autotune");
      request = TranslationRequestSchema.parse(
        applyProfile(raw as Record<string, unknown>, profileBase),
      );
    }
    const res = await translate(request, deps);
    return { content: [{ type: "text", text: JSON.stringify(res) }] };
  };
}

/** Pure tm_invalidate handler — testable without the MCP transport. */
export function makeInvalidateHandler(deps: TranslateDeps) {
  return async (args: {
    sourceLang?: string;
    targetLang?: string;
    namespace?: string;
    all?: boolean;
  }): Promise<ToolContent> => {
    // Guard: with no filter the delete matches every row. Require an explicit
    // `all: true` so an empty-args call can't silently wipe the whole TM.
    if (!args.sourceLang && !args.targetLang && !args.namespace && !args.all) {
      throw new Error(
        "tm_invalidate without a filter would delete ALL entries; pass sourceLang/targetLang/namespace, or all: true to confirm",
      );
    }
    await deps.tm.invalidate({
      sourceLang: args.sourceLang,
      targetLang: args.targetLang,
      namespace: args.namespace,
    });
    return { content: [{ type: "text", text: "ok" }] };
  };
}

/** Pure tm_lookup handler — exact TM lookup, returns the entry JSON (or null). */
export function makeLookupHandler(deps: TranslateDeps) {
  return async (args: {
    sourceText: string;
    sourceLang: string;
    targetLang: string;
    namespace?: string;
  }): Promise<ToolContent> => {
    const entry = await deps.tm.lookupExact(
      args.sourceText,
      args.sourceLang,
      args.targetLang,
      args.namespace,
    );
    return { content: [{ type: "text", text: JSON.stringify(entry) }] };
  };
}

export function createMcpServer(
  deps: TranslateDeps,
  profileBase?: string,
): McpServer {
  const server = new McpServer({ name: "yaku", version: "0.1.0" });
  const handler = makeTranslateHandler(deps, profileBase);
  const invalidateHandler = makeInvalidateHandler(deps);
  const lookupHandler = makeLookupHandler(deps);
  const optStr = TranslationRequestSchema.shape.sourceLang.optional();

  server.registerTool(
    "translate",
    {
      title: "Translate",
      description:
        "Agentic translation of a structured document into one or more target languages.",
      inputSchema: TranslationRequestSchema.shape,
    },
    async (args) =>
      (await handler(args)) as ToolContent & { [x: string]: unknown },
  );

  server.registerTool(
    "tm_invalidate",
    {
      title: "Invalidate translation memory",
      description: "Remove TM entries matching a filter.",
      inputSchema: {
        sourceLang: optStr,
        targetLang: optStr,
        namespace: optStr,
        all: z
          .boolean()
          .optional()
          .describe("required confirmation when no filter is given"),
      },
    },
    async (args) =>
      (await invalidateHandler(args)) as ToolContent & { [x: string]: unknown },
  );

  server.registerTool(
    "tm_lookup",
    {
      title: "Look up translation memory",
      description: "Exact TM lookup; returns the matching entry JSON or null.",
      inputSchema: {
        sourceText: z.string(),
        sourceLang: z.string(),
        targetLang: z.string(),
        namespace: z.string().optional(),
      },
    },
    async (args) =>
      (await lookupHandler(args)) as ToolContent & { [x: string]: unknown },
  );

  return server;
}

// Run directly over stdio.
// pathToFileURL handles spaces/percent-chars in paths that a naive
// `file://${argv[1]}` string comparison would miss.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const deps: TranslateDeps = {
    provider: createProvider(resolveProviderConfig()),
    tm: createTranslationMemory({
      backend: "sqlite",
      path: process.env.YAKU_TM_PATH ?? "yaku-tm.sqlite",
    }),
  };
  const server = createMcpServer(deps, process.env.YAKU_PROFILE_BASE);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
