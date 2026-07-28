import { describe, it, expect } from "vitest";
import { resolveProviderConfig } from "./index.js";

// Regression coverage for Important 5: deleting
// `baseURL: process.env.YAKU_BASE_URL` from the API's provider construction
// previously left the suite fully green.
describe("resolveProviderConfig", () => {
  it("defaults provider to openai when YAKU_PROVIDER is unset", () => {
    expect(resolveProviderConfig({} as NodeJS.ProcessEnv).provider).toBe(
      "openai",
    );
  });

  it("reads YAKU_PROVIDER", () => {
    expect(
      resolveProviderConfig({
        YAKU_PROVIDER: "openrouter",
      } as NodeJS.ProcessEnv).provider,
    ).toBe("openrouter");
  });

  it("reads YAKU_BASE_URL into baseURL", () => {
    expect(
      resolveProviderConfig({
        YAKU_PROVIDER: "openai-compatible",
        YAKU_BASE_URL: "http://localhost:8000/v1",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      provider: "openai-compatible",
      baseURL: "http://localhost:8000/v1",
      allowNoApiKey: false,
    });
  });

  it("leaves baseURL undefined when YAKU_BASE_URL is unset", () => {
    expect(
      resolveProviderConfig({} as NodeJS.ProcessEnv).baseURL,
    ).toBeUndefined();
  });

  it("reads YAKU_ALLOW_NO_API_KEY as an explicit opt-in, defaulting to false", () => {
    expect(
      resolveProviderConfig({
        YAKU_ALLOW_NO_API_KEY: "1",
      } as NodeJS.ProcessEnv).allowNoApiKey,
    ).toBe(true);
    expect(
      resolveProviderConfig({
        YAKU_ALLOW_NO_API_KEY: "true",
      } as NodeJS.ProcessEnv).allowNoApiKey,
    ).toBe(true);
    expect(resolveProviderConfig({} as NodeJS.ProcessEnv).allowNoApiKey).toBe(
      false,
    );
  });
});
