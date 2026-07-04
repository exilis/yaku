import { Hono } from "hono";
import {
  translate,
  TranslationRequestSchema,
  type TranslateDeps,
} from "@yaku/core";

export function createApp(
  deps: TranslateDeps,
  opts?: { profileBase?: string },
) {
  const app = new Hono();

  // Structured 500s: provider failures (e.g. missing OPENAI_API_KEY) get a
  // JSON error body consistent with the 400 handling below, not a bare 500.
  app.onError((err, c) => {
    console.error(`[yaku-api] ${err.stack ?? err}`);
    return c.json({ error: "internal error", message: err.message }, 500);
  });

  app.get("/health", (c) => c.json({ status: "ok" }));

  app.post("/translate", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }
    const parsed = TranslationRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "validation failed", issues: parsed.error.issues },
        400,
      );
    }
    // Merge the profile over the RAW body, not the parsed request: parsing
    // materializes nested Zod defaults (e.g. tm.fuzzyThreshold), which would
    // then clobber the profile's tuned values in the one-level-deep merge.
    // Only fields the caller actually sent should win over the profile.
    let request = parsed.data;
    if (opts?.profileBase) {
      const { applyProfile } = await import("@yaku/autotune");
      const merged = TranslationRequestSchema.safeParse(
        applyProfile(raw as Record<string, unknown>, opts.profileBase),
      );
      if (!merged.success) {
        return c.json(
          {
            error: "profile merge produced invalid request",
            issues: merged.error.issues,
          },
          400,
        );
      }
      request = merged.data;
    }
    const res = await translate(request, deps);
    return c.json(res);
  });

  return app;
}
