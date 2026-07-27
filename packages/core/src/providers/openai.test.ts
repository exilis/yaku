import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import type OpenAI from "openai";
import { OpenAIProvider } from "./openai.js";

// Minimal fake OpenAI client: we only stub `chat.completions.create`, so cast
// through `unknown` to the narrow `Pick<OpenAI, "chat">` the provider accepts.
type FakeClient = Pick<OpenAI, "chat">;

const schema = z.object({ translations: z.record(z.string(), z.string()) });

describe("OpenAIProvider", () => {
  it("parses a JSON content response into the schema", async () => {
    const fakeClient = {
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue({
            choices: [
              {
                message: {
                  content: JSON.stringify({ translations: { s1: "やあ" } }),
                },
              },
            ],
            usage: { prompt_tokens: 12, completion_tokens: 4 },
          }),
        },
      },
    };
    const p = new OpenAIProvider({
      client: fakeClient as unknown as FakeClient,
    });
    const r = await p.complete({
      role: "translator",
      system: "sys",
      prompt: "p",
      schema,
      model: "gpt-4o",
    });
    expect(r.value.translations.s1).toBe("やあ");
    expect(r.usage.inputTokens).toBe(12);
    expect(r.usage.outputTokens).toBe(4);
  });

  it("attributes a USD cost from the pricing table so budgets can trip", async () => {
    const fakeClient = {
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue({
            choices: [
              {
                message: {
                  content: JSON.stringify({ translations: { s1: "x" } }),
                },
              },
            ],
            usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 },
          }),
        },
      },
    };
    const p = new OpenAIProvider({
      client: fakeClient as unknown as FakeClient,
    });
    const r = await p.complete({
      role: "translator",
      system: "sys",
      prompt: "p",
      schema,
      model: "gpt-4o", // $2.5/M in + $10/M out
    });
    expect(r.usage.usd).toBeCloseTo(12.5, 6);
  });

  it("uses a caller-supplied pricing override for unknown models", async () => {
    const fakeClient = {
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue({
            choices: [
              {
                message: {
                  content: JSON.stringify({ translations: { s1: "x" } }),
                },
              },
            ],
            usage: { prompt_tokens: 2_000_000, completion_tokens: 0 },
          }),
        },
      },
    };
    const p = new OpenAIProvider({
      client: fakeClient as unknown as FakeClient,
      pricing: { "my-model": { in: 3, out: 9 } },
    });
    const r = await p.complete({
      role: "translator",
      system: "sys",
      prompt: "p",
      schema,
      model: "my-model",
    });
    expect(r.usage.usd).toBeCloseTo(6, 6);
  });

  it("retries then throws on repeated invalid JSON", async () => {
    const fakeClient = {
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue({
            choices: [{ message: { content: "not json" } }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          }),
        },
      },
    };
    const p = new OpenAIProvider({
      client: fakeClient as unknown as FakeClient,
      parseRetries: 1,
    });
    await expect(
      p.complete({
        role: "translator",
        system: "sys",
        prompt: "p",
        schema,
        model: "gpt-4o",
      }),
    ).rejects.toThrow();
  });

  it("retries the network call via withRetry then succeeds", async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(new Error("rate limit"))
      .mockResolvedValue({
        choices: [
          {
            message: {
              content: JSON.stringify({ translations: { s1: "ok" } }),
            },
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    const fakeClient = { chat: { completions: { create } } };
    const p = new OpenAIProvider({
      client: fakeClient as unknown as FakeClient,
    });
    const r = await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "gpt-4o",
    });
    expect(r.value.translations.s1).toBe("ok");
    expect(create).toHaveBeenCalledTimes(2); // failed once, retried, succeeded
  });

  it("repairs on a first bad response then succeeds on retry (parse-retry success path)", async () => {
    const create = vi
      .fn()
      .mockResolvedValueOnce({
        choices: [{ message: { content: "not json" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      })
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: JSON.stringify({ translations: { s1: "fixed" } }),
            },
          },
        ],
        usage: { prompt_tokens: 2, completion_tokens: 2 },
      });
    const fakeClient = { chat: { completions: { create } } };
    const p = new OpenAIProvider({
      client: fakeClient as unknown as FakeClient,
      parseRetries: 1,
    });
    const r = await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "gpt-4o",
    });
    expect(r.value.translations.s1).toBe("fixed");
    expect(create).toHaveBeenCalledTimes(2);
    expect(r.usage.inputTokens).toBe(2); // usage from the successful (second) attempt
  });

  it("retries on valid JSON that fails the schema, then throws after exhaustion", async () => {
    const create = vi.fn().mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ wrong: 1 }) } }], // valid JSON, wrong shape
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
    const fakeClient = { chat: { completions: { create } } };
    const p = new OpenAIProvider({
      client: fakeClient as unknown as FakeClient,
      parseRetries: 1,
    });
    await expect(
      p.complete({
        role: "translator",
        system: "s",
        prompt: "p",
        schema,
        model: "gpt-4o",
      }),
    ).rejects.toThrow();
    expect(create).toHaveBeenCalledTimes(2); // initial + 1 parse retry
  });
});

describe("OpenAIProvider key resolution", () => {
  it("throws naming OPENAI_API_KEY when no client and no key are available", () => {
    const prev = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      expect(() => new OpenAIProvider({})).toThrow(/OPENAI_API_KEY/);
    } finally {
      if (prev !== undefined) process.env.OPENAI_API_KEY = prev;
    }
  });

  it("does not require a key when a client double is supplied", () => {
    const prev = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const client = {
        chat: { completions: { create: vi.fn() } },
      } as unknown as Pick<OpenAI, "chat">;
      expect(() => new OpenAIProvider({ client })).not.toThrow();
    } finally {
      if (prev !== undefined) process.env.OPENAI_API_KEY = prev;
    }
  });
});

describe("OpenAIProvider request shape (characterisation)", () => {
  const schema = z.object({ translations: z.record(z.string(), z.string()) });

  function fake() {
    const create = vi.fn().mockResolvedValue({
      choices: [
        { message: { content: JSON.stringify({ translations: { s1: "x" } }) } },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 1000 },
    });
    return {
      client: { chat: { completions: { create } } } as unknown as Pick<
        OpenAI,
        "chat"
      >,
      create,
    };
  }

  it("still sends response_format json_object", async () => {
    const { client, create } = fake();
    await new OpenAIProvider({ client }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "gpt-4o-mini",
    });
    expect(create.mock.calls[0]![0]).toHaveProperty("response_format", {
      type: "json_object",
    });
  });

  it("is named openai", () => {
    expect(new OpenAIProvider({ client: fake().client }).name).toBe("openai");
  });

  it("prices a known model from the built-in table", async () => {
    const { client } = fake();
    const res = await new OpenAIProvider({ client }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "gpt-4o-mini",
    });
    // 1000 in + 1000 out at 0.15 / 0.60 per 1M
    expect(res.usage.usd).toBeCloseTo(0.00015 + 0.0006, 10);
  });

  it("falls back to the default price for an unknown model", async () => {
    const { client } = fake();
    const res = await new OpenAIProvider({ client }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "not-in-the-table",
    });
    // fallback is 1.0 / 4.0 per 1M
    expect(res.usage.usd).toBeCloseTo(0.001 + 0.004, 10);
  });

  it("honours a caller-supplied pricing override", async () => {
    const { client } = fake();
    const res = await new OpenAIProvider({
      client,
      pricing: { "gpt-4o-mini": { in: 100, out: 200 } },
    }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "gpt-4o-mini",
    });
    expect(res.usage.usd).toBeCloseTo(0.1 + 0.2, 10);
  });

  it("reports token counts from the response", async () => {
    const { client } = fake();
    const res = await new OpenAIProvider({ client }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "gpt-4o-mini",
    });
    expect(res.usage.inputTokens).toBe(1000);
    expect(res.usage.outputTokens).toBe(1000);
  });

  it("throws with the openai: prefix (not the old OpenAIProvider: prefix) on unparseable responses", async () => {
    const create = vi.fn().mockResolvedValue({
      choices: [{ message: { content: "not json" } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
    const client = { chat: { completions: { create } } } as unknown as Pick<
      OpenAI,
      "chat"
    >;
    await expect(
      new OpenAIProvider({ client, parseRetries: 0 }).complete({
        role: "translator",
        system: "s",
        prompt: "p",
        schema,
        model: "gpt-4o-mini",
      }),
    ).rejects.toThrow(/^openai: failed to parse response into schema/);
  });

  it("treats missing usage as zero tokens rather than throwing", async () => {
    const create = vi.fn().mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ translations: {} }) } }],
    });
    const client = {
      chat: { completions: { create } },
    } as unknown as Pick<OpenAI, "chat">;
    const res = await new OpenAIProvider({ client }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "gpt-4o-mini",
    });
    expect(res.usage.inputTokens).toBe(0);
    expect(res.usage.outputTokens).toBe(0);
  });
});
