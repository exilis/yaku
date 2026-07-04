import OpenAI from "openai";
import type { LLMProvider, CompleteArgs, TokenUsage } from "./types.js";
import { withRetry } from "./retry.js";

/** USD per 1M tokens, used to attribute a dollar cost to each call so that
 *  `config.budget.maxUsd` can actually trip. Extend/override via options. */
export const OPENAI_PRICING: Record<string, { in: number; out: number }> = {
  "gpt-4o-mini": { in: 0.15, out: 0.6 },
  "gpt-4o": { in: 2.5, out: 10 },
  "gpt-4.1-mini": { in: 0.4, out: 1.6 },
  "gpt-4.1": { in: 2.0, out: 8.0 },
};

/** Price used when a model id is not in the table (conservative-ish default). */
const FALLBACK_PRICE = { in: 1.0, out: 4.0 };

export interface OpenAIProviderOptions {
  client?: Pick<OpenAI, "chat">;
  apiKey?: string;
  parseRetries?: number;
  /** Override/extend the built-in USD-per-1M-token pricing table. */
  pricing?: Record<string, { in: number; out: number }>;
}

export class OpenAIProvider implements LLMProvider {
  name = "openai";
  private client: Pick<OpenAI, "chat">;
  private parseRetries: number;
  private pricing: Record<string, { in: number; out: number }>;

  constructor(opts: OpenAIProviderOptions = {}) {
    this.client =
      opts.client ??
      new OpenAI({ apiKey: opts.apiKey ?? process.env.OPENAI_API_KEY });
    this.parseRetries = opts.parseRetries ?? 1;
    this.pricing = { ...OPENAI_PRICING, ...opts.pricing };
  }

  async complete<T>(
    args: CompleteArgs<T>,
  ): Promise<{ value: T; usage: TokenUsage }> {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.parseRetries; attempt++) {
      const res = await withRetry(() =>
        this.client.chat.completions.create({
          model: args.model,
          temperature: args.temperature ?? 0,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: args.system },
            {
              role: "user",
              content:
                attempt === 0
                  ? args.prompt
                  : `${args.prompt}\n\nIMPORTANT: respond with ONLY valid JSON matching the requested schema.`,
            },
          ],
        }),
      );
      const content = res.choices[0]?.message?.content ?? "";
      const inputTokens = res.usage?.prompt_tokens ?? 0;
      const outputTokens = res.usage?.completion_tokens ?? 0;
      const price = this.pricing[args.model] ?? FALLBACK_PRICE;
      const usage: TokenUsage = {
        inputTokens,
        outputTokens,
        usd: (inputTokens / 1e6) * price.in + (outputTokens / 1e6) * price.out,
      };
      try {
        const parsed = args.schema.parse(JSON.parse(content));
        return { value: parsed, usage };
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error(
      `OpenAIProvider: failed to parse response into schema: ${String(lastErr)}`,
      { cause: lastErr },
    );
  }
}
