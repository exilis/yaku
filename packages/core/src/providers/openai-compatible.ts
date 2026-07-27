import OpenAI from "openai";
import type { LLMProvider, CompleteArgs, TokenUsage } from "./types.js";
import { withRetry } from "./retry.js";

/** The `usage` block as it comes off the wire. OpenAI-compatible gateways add
 *  their own fields — OpenRouter reports a real `cost` — so this stays open. */
export interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  cost?: number;
  [k: string]: unknown;
}

/** How a provider turns wire usage into billable usage. This is the only
 *  behavioural difference between OpenAI and a gateway: OpenAI computes dollars
 *  from a local price table, a gateway reads them off the response. */
export type CostOf = (usage: RawUsage | undefined, model: string) => TokenUsage;

export interface OpenAICompatibleOptions {
  /** Reported as `LLMProvider.name`; reaches traces and logs, so it must
   *  identify the service actually being called. */
  name: string;
  baseURL?: string;
  apiKey?: string;
  client?: Pick<OpenAI, "chat">;
  parseRetries?: number;
  /** Omit to send no `response_format` at all, which maximises the set of
   *  models that will accept the request. */
  responseFormat?: { type: "json_object" };
  costOf: CostOf;
  /** Extra top-level request fields for gateway-specific options. */
  extraBody?: Record<string, unknown>;
}

/**
 * The shared engine for any OpenAI-compatible chat-completions endpoint.
 *
 * Schema conformance is enforced by Zod after the response arrives, not by the
 * API: ask for JSON, validate, and on failure retry once with an explicit
 * instruction. That is what makes this portable across endpoints whose
 * structured-output support varies or is absent.
 */
export class OpenAICompatibleProvider implements LLMProvider {
  name: string;
  private client: Pick<OpenAI, "chat">;
  private parseRetries: number;
  private responseFormat?: { type: "json_object" };
  private costOf: CostOf;
  private extraBody: Record<string, unknown>;

  constructor(opts: OpenAICompatibleOptions) {
    this.name = opts.name;
    this.client =
      opts.client ?? new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseURL });
    this.parseRetries = opts.parseRetries ?? 1;
    this.responseFormat = opts.responseFormat;
    this.costOf = opts.costOf;
    this.extraBody = opts.extraBody ?? {};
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
          ...(this.responseFormat
            ? { response_format: this.responseFormat }
            : {}),
          ...this.extraBody,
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
      const usage = this.costOf(res.usage as RawUsage | undefined, args.model);
      try {
        const parsed = args.schema.parse(JSON.parse(content));
        return { value: parsed, usage };
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error(
      `${this.name}: failed to parse response into schema: ${String(lastErr)}`,
      { cause: lastErr },
    );
  }
}
