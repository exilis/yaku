import { describe, it, expect } from "vitest";
import { runTranslate, resolveProviderConfig } from "./translate-cmd.js";
import { MockProvider, SqliteTranslationMemory } from "@yaku/core";

describe("runTranslate", () => {
  it("reads a request object and returns a response object", async () => {
    const provider = new MockProvider({
      translator: [{ translations: { t: "やあ" } }],
      reviewer: [{ passed: true, confidence: { t: 0.9 }, critique: "" }],
    });
    const tm = new SqliteTranslationMemory(":memory:");
    const res = await runTranslate(
      {
        sourceLang: "en",
        targetLangs: ["ja"],
        document: { segments: [{ id: "t", text: "Hello there now" }] },
        config: {
          tm: { enabled: false, fuzzy: "off", fuzzyThreshold: 0.85 },
          models: {
            translator: { provider: "mock", model: "m" },
            reviewer: { provider: "mock", model: "m" },
          },
        },
      },
      { provider, tm },
    );
    expect(res.results[0]!.segments[0]!.translatedText).toBe("やあ");
  });

  it("rejects an invalid request with a validation error", async () => {
    const provider = new MockProvider({});
    const tm = new SqliteTranslationMemory(":memory:");
    // Deliberately malformed request (empty targetLangs/segments) to exercise the
    // validation path; the cast bypasses the compile-time type to reach runtime validation.
    await expect(
      runTranslate(
        {
          sourceLang: "en",
          targetLangs: [],
          document: { segments: [] },
        } as unknown as Parameters<typeof runTranslate>[0],
        { provider, tm },
      ),
    ).rejects.toThrow();
  });
});

describe("resolveProviderConfig", () => {
  // Regression coverage for Important 5: deleting `baseURL: opts.baseUrl`
  // (or the allowNoApiKey wiring) from the CLI's provider construction left
  // the suite fully green before this test existed.
  it("passes --base-url through as baseURL", () => {
    expect(
      resolveProviderConfig({
        provider: "openai-compatible",
        baseUrl: "http://localhost:8000/v1",
      }),
    ).toEqual({
      provider: "openai-compatible",
      baseURL: "http://localhost:8000/v1",
      allowNoApiKey: undefined,
    });
  });

  it("passes --allow-no-api-key through", () => {
    expect(
      resolveProviderConfig({
        provider: "openai-compatible",
        baseUrl: "http://localhost:8000/v1",
        allowNoApiKey: true,
      }),
    ).toMatchObject({ allowNoApiKey: true });
  });

  it("leaves baseURL undefined when --base-url is not given", () => {
    expect(
      resolveProviderConfig({ provider: "openai" }).baseURL,
    ).toBeUndefined();
  });
});
