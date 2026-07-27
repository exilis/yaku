import { describe, it, expect, vi, afterEach } from "vitest";
import { z } from "zod";
import type OpenAI from "openai";
import { OpenAICompatibleProvider, noCost } from "./openai-compatible.js";

type FakeClient = Pick<OpenAI, "chat">;

const schema = z.object({ translations: z.record(z.string(), z.string()) });

const zeroCost = () => ({ inputTokens: 0, outputTokens: 0 });

function clientReturning(...responses: unknown[]): {
  client: FakeClient;
  create: ReturnType<typeof vi.fn>;
} {
  const create = vi.fn();
  for (const r of responses) create.mockResolvedValueOnce(r);
  return {
    client: { chat: { completions: { create } } } as unknown as FakeClient,
    create,
  };
}

function ok(content: unknown, usage?: Record<string, unknown>) {
  return {
    choices: [{ message: { content: JSON.stringify(content) } }],
    usage: usage ?? { prompt_tokens: 10, completion_tokens: 5 },
  };
}

describe("OpenAICompatibleProvider", () => {
  it("parses a JSON response into the schema", async () => {
    const { client } = clientReturning(ok({ translations: { s1: "やあ" } }));
    const p = new OpenAICompatibleProvider({
      name: "test",
      client,
      costOf: zeroCost,
    });
    const res = await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(res.value).toEqual({ translations: { s1: "やあ" } });
  });

  it("reports its configured name", () => {
    const { client } = clientReturning();
    const p = new OpenAICompatibleProvider({
      name: "gateway",
      client,
      costOf: zeroCost,
    });
    expect(p.name).toBe("gateway");
  });

  it("sends responseFormat only when one is configured", async () => {
    const withFormat = clientReturning(ok({ translations: {} }));
    await new OpenAICompatibleProvider({
      name: "a",
      client: withFormat.client,
      responseFormat: { type: "json_object" },
      costOf: zeroCost,
    }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(withFormat.create.mock.calls[0]![0]).toHaveProperty(
      "response_format",
      {
        type: "json_object",
      },
    );

    const without = clientReturning(ok({ translations: {} }));
    await new OpenAICompatibleProvider({
      name: "b",
      client: without.client,
      costOf: zeroCost,
    }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(without.create.mock.calls[0]![0]).not.toHaveProperty(
      "response_format",
    );
  });

  it("retries once with a nudge when the first response fails the schema", async () => {
    const { client, create } = clientReturning(
      ok({ wrong: true }),
      ok({ translations: { s1: "ok" } }),
    );
    const p = new OpenAICompatibleProvider({
      name: "test",
      client,
      costOf: zeroCost,
    });
    const res = await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(res.value).toEqual({ translations: { s1: "ok" } });
    expect(create).toHaveBeenCalledTimes(2);
    const second = create.mock.calls[1]![0] as {
      messages: { role: string; content: string }[];
    };
    expect(second.messages[1]!.content).toContain("ONLY valid JSON");
  });

  it("throws naming the schema failure after retries are exhausted", async () => {
    const { client } = clientReturning(ok({ wrong: 1 }), ok({ wrong: 2 }));
    const p = new OpenAICompatibleProvider({
      name: "test",
      client,
      costOf: zeroCost,
    });
    await expect(
      p.complete({
        role: "translator",
        system: "s",
        prompt: "p",
        schema,
        model: "m",
      }),
    ).rejects.toThrow(/failed to parse response into schema/);
  });

  it("delegates cost to costOf, passing the raw usage and model", async () => {
    const { client } = clientReturning(
      ok(
        { translations: {} },
        { prompt_tokens: 7, completion_tokens: 3, cost: 0.5 },
      ),
    );
    const costOf = vi.fn().mockReturnValue({
      inputTokens: 7,
      outputTokens: 3,
      usd: 0.5,
    });
    const p = new OpenAICompatibleProvider({ name: "test", client, costOf });
    const res = await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m-1",
    });
    expect(costOf).toHaveBeenCalledWith(
      { prompt_tokens: 7, completion_tokens: 3, cost: 0.5 },
      "m-1",
    );
    expect(res.usage).toEqual({ inputTokens: 7, outputTokens: 3, usd: 0.5 });
  });

  it("merges extraBody into the request", async () => {
    const { client, create } = clientReturning(ok({ translations: {} }));
    await new OpenAICompatibleProvider({
      name: "test",
      client,
      costOf: zeroCost,
      extraBody: { transforms: ["middle-out"] },
    }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(create.mock.calls[0]![0]).toHaveProperty("transforms", [
      "middle-out",
    ]);
  });

  it("passes temperature through, defaulting to 0", async () => {
    const { client, create } = clientReturning(
      ok({ translations: {} }),
      ok({ translations: {} }),
    );
    const p = new OpenAICompatibleProvider({
      name: "t",
      client,
      costOf: zeroCost,
    });
    await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(create.mock.calls[0]![0]).toHaveProperty("temperature", 0);
    await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
      temperature: 0.7,
    });
    expect(create.mock.calls[1]![0]).toHaveProperty("temperature", 0.7);
  });

  it("warns once, naming the model, when costOf reports no usd (the generic openai-compatible provider's shape)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = clientReturning(
      ok({ translations: {} }),
      ok({ translations: {} }),
    );
    // `noCost` is exactly what `createProvider({ provider: "openai-compatible" })`
    // uses, so this pins that the generic provider inherits the warning from
    // this base rather than staying silent (Important 3).
    const p = new OpenAICompatibleProvider({
      name: "openai-compatible",
      client,
      costOf: noCost,
    });
    await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "some-model",
    });
    await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "some-model",
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain("some-model");
    expect(String(warn.mock.calls[0]![0])).toContain("openai-compatible");
  });

  it("does not warn when costOf reports a usd value", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = clientReturning(ok({ translations: {} }));
    const p = new OpenAICompatibleProvider({
      name: "test",
      client,
      costOf: () => ({ inputTokens: 1, outputTokens: 1, usd: 0.01 }),
    });
    await p.complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "m",
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("puts extraBody first so model/temperature/response_format always win over a same-named extraBody field", async () => {
    const { client, create } = clientReturning(ok({ translations: {} }));
    await new OpenAICompatibleProvider({
      name: "test",
      client,
      responseFormat: { type: "json_object" },
      costOf: zeroCost,
      extraBody: { model: "should-not-win", temperature: 999 },
    }).complete({
      role: "translator",
      system: "s",
      prompt: "p",
      schema,
      model: "real-model",
      temperature: 0.3,
    });
    const sent = create.mock.calls[0]![0] as {
      model: string;
      temperature: number;
    };
    expect(sent.model).toBe("real-model");
    expect(sent.temperature).toBe(0.3);
  });
});

describe("OpenAICompatibleProvider apiKey safety", () => {
  afterEach(() => {
    delete process.env.OPENAI_API_KEY;
  });

  it("never lets the openai SDK's OPENAI_API_KEY default fire when apiKey is omitted", async () => {
    process.env.OPENAI_API_KEY = "sk-should-never-be-used";
    // No `client` override: this constructs a real `openai` SDK client. If
    // the base passed `apiKey: undefined` through, the SDK would silently
    // read OPENAI_API_KEY from the environment instead of using "".
    const p = new OpenAICompatibleProvider({
      name: "generic",
      baseURL: "http://localhost:1/v1",
      costOf: zeroCost,
    });
    // The constructed `openai` SDK client's own `.apiKey` must be the empty
    // sentinel, never the value read from OPENAI_API_KEY.
    const inner = (p as unknown as { client: OpenAI }).client;
    expect(inner.apiKey).toBe("");
  });
});
