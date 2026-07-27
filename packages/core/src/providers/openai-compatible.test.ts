import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import type OpenAI from "openai";
import { OpenAICompatibleProvider } from "./openai-compatible.js";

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
});
