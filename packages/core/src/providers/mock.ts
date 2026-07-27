import type {
  LLMProvider,
  CompleteArgs,
  LLMRole,
  TokenUsage,
} from "./types.js";

type Script = Partial<Record<LLMRole, unknown[]>>;

export interface MockProviderOptions {
  // Dollar cost reported per call. Defaults to 0 (a measured, real zero) to
  // preserve existing test behavior. Pass `undefined` explicitly to simulate
  // a provider that reports no cost at all (e.g. BYOK gateway routing, or a
  // generic openai-compatible endpoint with no pricing).
  usd?: number;
  reportsCost?: boolean;
}

export class MockProvider implements LLMProvider {
  name = "mock";
  private queues: Map<LLMRole, unknown[]>;
  private reportsCost: boolean;
  private usd: number;
  public calls: Array<{ role: LLMRole; prompt: string }> = [];

  constructor(script: Script, opts: MockProviderOptions = {}) {
    this.queues = new Map();
    for (const role of Object.keys(script) as LLMRole[]) {
      this.queues.set(role, [...(script[role] ?? [])]);
    }
    this.reportsCost = opts.reportsCost ?? true;
    this.usd = opts.usd ?? 0;
  }

  async complete<T>(
    args: CompleteArgs<T>,
  ): Promise<{ value: T; usage: TokenUsage }> {
    this.calls.push({ role: args.role, prompt: args.prompt });
    const q = this.queues.get(args.role);
    if (!q || q.length === 0) {
      throw new Error(
        `MockProvider: no scripted response for role "${args.role}"`,
      );
    }
    const raw = q.shift();
    const value = args.schema.parse(raw); // validate against the demanded schema
    const usage: TokenUsage = {
      inputTokens: args.prompt.length,
      outputTokens: 1,
      ...(this.reportsCost ? { usd: this.usd } : {}),
    };
    return { value, usage };
  }
}
