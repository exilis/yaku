import { describe, it, expect, vi, afterEach, afterAll } from "vitest";
import { z } from "zod";
import type OpenAI from "openai";
import { OpenRouterProvider, OPENROUTER_BASE_URL } from "./openrouter.js";

const schema = z.object({ translations: z.record(z.string(), z.string()) });

function fake(usage?: Record<string, unknown>) {
  const create = vi.fn().mockResolvedValue({
    choices: [
      { message: { content: JSON.stringify({ translations: { s1: "x" } }) } },
    ],
    usage,
  });
  return {
    client: { chat: { completions: { create } } } as unknown as Pick<
      OpenAI,
      "chat"
    >,
    create,
  };
}

const call = {
  role: "translator" as const,
  system: "s",
  prompt: "p",
  schema,
  model: "anthropic/claude-sonnet-latest",
};

afterEach(() => vi.restoreAllMocks());

describe("OpenRouterProvider", () => {
  it("is named openrouter", () => {
    expect(new OpenRouterProvider({ client: fake().client }).name).toBe(
      "openrouter",
    );
  });

  it("exposes the gateway base url", () => {
    expect(OPENROUTER_BASE_URL).toBe("https://openrouter.ai/api/v1");
  });

  it("never sends response_format", async () => {
    const { client, create } = fake({
      prompt_tokens: 1,
      completion_tokens: 1,
    });
    await new OpenRouterProvider({ client }).complete(call);
    expect(create.mock.calls[0]![0]).not.toHaveProperty("response_format");
  });

  it("takes the reported cost as usd", async () => {
    const { client } = fake({
      prompt_tokens: 100,
      completion_tokens: 50,
      cost: 0.0234,
    });
    const res = await new OpenRouterProvider({ client }).complete(call);
    expect(res.usage.usd).toBeCloseTo(0.0234, 10);
    expect(res.usage.inputTokens).toBe(100);
    expect(res.usage.outputTokens).toBe(50);
  });

  it("applies the creditsToUsd multiplier", async () => {
    const { client } = fake({
      prompt_tokens: 1,
      completion_tokens: 1,
      cost: 2,
    });
    const res = await new OpenRouterProvider({
      client,
      creditsToUsd: 0.5,
    }).complete(call);
    expect(res.usage.usd).toBeCloseTo(1, 10);
  });

  it("leaves usd undefined and warns when cost is absent", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = fake({ prompt_tokens: 5, completion_tokens: 5 });
    const res = await new OpenRouterProvider({ client }).complete(call);
    expect(res.usage.usd).toBeUndefined();
    expect(res.usage.inputTokens).toBe(5);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain(
      "anthropic/claude-sonnet-latest",
    );
  });

  it("warns only once even across several cost-less calls", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = fake({ prompt_tokens: 1, completion_tokens: 1 });
    const p = new OpenRouterProvider({ client });
    await p.complete(call);
    await p.complete(call);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("still parses the response into the schema", async () => {
    const { client } = fake({
      prompt_tokens: 1,
      completion_tokens: 1,
      cost: 0,
    });
    const res = await new OpenRouterProvider({ client }).complete(call);
    expect(res.value).toEqual({ translations: { s1: "x" } });
  });
});

describe("OpenRouterProvider key resolution (credential-disclosure regression)", () => {
  const ENV_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY"] as const;
  type EnvKey = (typeof ENV_KEYS)[number];
  const saved: Partial<Record<EnvKey, string | undefined>> = {};
  for (const k of ENV_KEYS) saved[k] = process.env[k];

  function setEnv(vars: Partial<Record<EnvKey, string>>) {
    for (const k of ENV_KEYS) {
      if (k in vars) process.env[k] = vars[k];
      else delete process.env[k];
    }
  }

  afterEach(() => setEnv({}));
  afterAll(() => {
    setEnv(
      Object.fromEntries(
        ENV_KEYS.filter((k) => saved[k] !== undefined).map((k) => [
          k,
          saved[k]!,
        ]),
      ) as Partial<Record<EnvKey, string>>,
    );
  });

  it("throws naming OPENROUTER_API_KEY rather than silently using OPENAI_API_KEY", () => {
    setEnv({ OPENAI_API_KEY: "sk-openai-should-never-be-sent-to-openrouter" });
    expect(() => new OpenRouterProvider({})).toThrow(/OPENROUTER_API_KEY/);
  });

  it("constructs successfully once OPENROUTER_API_KEY is set", () => {
    setEnv({ OPENROUTER_API_KEY: "sk-or" });
    expect(new OpenRouterProvider({}).name).toBe("openrouter");
  });

  it("throws naming OPENROUTER_API_KEY when no key at all is available", () => {
    setEnv({});
    expect(() => new OpenRouterProvider({})).toThrow(/OPENROUTER_API_KEY/);
  });
});
