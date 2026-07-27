import { describe, it, expect, afterEach, afterAll } from "vitest";
import { createProvider } from "./factory.js";

// These tests exercise the real `createProvider` -> real `openai` SDK
// construction path (no injected `client`), because the bug under test is
// specifically about what apiKey reaches the SDK constructor. Env vars are
// saved/restored around each test rather than stubbed with a fixed value, so
// "unset" genuinely means unset (vi.stubEnv cannot represent that).
const ENV_KEYS = [
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "YAKU_API_KEY",
] as const;
type EnvKey = (typeof ENV_KEYS)[number];
const saved: Partial<Record<EnvKey, string | undefined>> = {};
for (const k of ENV_KEYS) saved[k] = process.env[k];

function setEnv(vars: Partial<Record<EnvKey, string>>) {
  for (const k of ENV_KEYS) {
    if (k in vars) process.env[k] = vars[k];
    else delete process.env[k];
  }
}

afterEach(() => {
  setEnv({});
});

afterAll(() => {
  setEnv(
    Object.fromEntries(
      ENV_KEYS.filter((k) => saved[k] !== undefined).map((k) => [k, saved[k]!]),
    ) as Partial<Record<EnvKey, string>>,
  );
});

describe("createProvider", () => {
  it("builds an openai provider when OPENAI_API_KEY is set", () => {
    setEnv({ OPENAI_API_KEY: "sk-openai" });
    expect(createProvider({ provider: "openai" }).name).toBe("openai");
  });

  it("openai throws naming OPENAI_API_KEY when no key is available", () => {
    setEnv({});
    expect(() => createProvider({ provider: "openai" })).toThrow(
      /OPENAI_API_KEY/,
    );
  });

  it("builds an openrouter provider when OPENROUTER_API_KEY is set", () => {
    setEnv({ OPENROUTER_API_KEY: "sk-or" });
    expect(createProvider({ provider: "openrouter" }).name).toBe("openrouter");
  });

  it("openrouter does NOT fall back to OPENAI_API_KEY", () => {
    // A user who exported OPENAI_API_KEY (the README tells them to) but
    // forgot OPENROUTER_API_KEY must get an error naming the right
    // variable, never a silent send of their OpenAI credential elsewhere.
    setEnv({ OPENAI_API_KEY: "sk-openai-should-not-be-used" });
    expect(() => createProvider({ provider: "openrouter" })).toThrow(
      /OPENROUTER_API_KEY/,
    );
  });

  it("openrouter throws naming OPENROUTER_API_KEY when no key is available", () => {
    setEnv({});
    expect(() => createProvider({ provider: "openrouter" })).toThrow(
      /OPENROUTER_API_KEY/,
    );
  });

  it("builds the mock provider", () => {
    expect(createProvider({ provider: "mock" }).name).toBe("mock");
  });

  it("builds a generic compatible provider using YAKU_API_KEY", () => {
    setEnv({ YAKU_API_KEY: "sk-yaku" });
    const p = createProvider({
      provider: "openai-compatible",
      baseURL: "https://api.groq.com/openai/v1",
    });
    expect(p.name).toBe("openai-compatible");
  });

  it("openai-compatible does NOT fall back to OPENAI_API_KEY", () => {
    setEnv({ OPENAI_API_KEY: "sk-openai-should-not-be-used" });
    expect(() =>
      createProvider({
        provider: "openai-compatible",
        baseURL: "https://api.groq.com/openai/v1",
      }),
    ).toThrow(/YAKU_API_KEY|allowNoApiKey/);
  });

  it("openai-compatible refuses no key with no escape hatch", () => {
    setEnv({});
    expect(() =>
      createProvider({
        provider: "openai-compatible",
        baseURL: "https://api.groq.com/openai/v1",
      }),
    ).toThrow(/YAKU_API_KEY|allowNoApiKey/);
  });

  it("a keyless local endpoint works via the allowNoApiKey escape hatch", () => {
    setEnv({});
    const p = createProvider({
      provider: "openai-compatible",
      baseURL: "http://localhost:8000/v1",
      allowNoApiKey: true,
    });
    expect(p.name).toBe("openai-compatible");
  });

  it("refuses a generic compatible provider with no baseURL", () => {
    setEnv({ YAKU_API_KEY: "sk-yaku" });
    expect(() => createProvider({ provider: "openai-compatible" })).toThrow(
      /baseURL/,
    );
  });

  it("names the offending value on an unknown provider", () => {
    expect(() => createProvider({ provider: "nope" })).toThrow(/nope/);
  });

  it("rejects a baseURL for openai, naming the provider and the URL", () => {
    setEnv({ OPENAI_API_KEY: "sk-openai" });
    expect(() =>
      createProvider({ provider: "openai", baseURL: "http://localhost:1" }),
    ).toThrow(/openai/);
    expect(() =>
      createProvider({ provider: "openai", baseURL: "http://localhost:1" }),
    ).toThrow(/http:\/\/localhost:1/);
  });

  it("rejects a baseURL for openrouter", () => {
    setEnv({ OPENROUTER_API_KEY: "sk-or" });
    expect(() =>
      createProvider({
        provider: "openrouter",
        baseURL: "http://localhost:1",
      }),
    ).toThrow(/openrouter/);
  });

  it("rejects a baseURL for mock", () => {
    expect(() =>
      createProvider({ provider: "mock", baseURL: "http://localhost:1" }),
    ).toThrow(/mock/);
  });
});
