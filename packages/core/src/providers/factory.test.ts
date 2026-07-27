import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createProvider } from "./factory.js";

// The real `openai` SDK's constructor unconditionally requires an apiKey
// (falling back to reading `OPENAI_API_KEY` from the environment) even when
// only checking the resulting provider's `name` and never issuing a network
// call. Stub a harmless key so construction succeeds without touching the
// network; this does not change what any test below asserts.
beforeEach(() => {
  vi.stubEnv("OPENAI_API_KEY", "test-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("createProvider", () => {
  it("builds an openai provider", () => {
    expect(createProvider({ provider: "openai" }).name).toBe("openai");
  });

  it("builds an openrouter provider", () => {
    expect(createProvider({ provider: "openrouter" }).name).toBe("openrouter");
  });

  it("builds the mock provider", () => {
    expect(createProvider({ provider: "mock" }).name).toBe("mock");
  });

  it("builds a generic compatible provider against a supplied baseURL", () => {
    const p = createProvider({
      provider: "openai-compatible",
      baseURL: "https://api.groq.com/openai/v1",
    });
    expect(p.name).toBe("openai-compatible");
  });

  it("refuses a generic compatible provider with no baseURL", () => {
    expect(() => createProvider({ provider: "openai-compatible" })).toThrow(
      /baseURL/,
    );
  });

  it("names the offending value on an unknown provider", () => {
    expect(() => createProvider({ provider: "nope" })).toThrow(/nope/);
  });
});
