import type { TokenUsage } from "../providers/types.js";
import type { Cost } from "../schemas/index.js";

export interface BudgetOptions {
  maxUsd?: number;
}

export class CostTracker {
  total: Cost = { inputTokens: 0, outputTokens: 0, usd: 0 };
  // Whether every call seen so far reported a dollar cost. Once a call omits
  // `usd`, the language's spend is permanently unmeasured (spec:
  // LeaveCostUnmeasured) — a later priced call must not make a partial total
  // look like a complete one again.
  private measured = true;
  constructor(private budget: BudgetOptions = {}) {}

  add(usage: TokenUsage): void {
    this.total.inputTokens += usage.inputTokens;
    this.total.outputTokens += usage.outputTokens;
    if (usage.usd === undefined) {
      this.measured = false;
      this.total.usd = undefined;
    } else if (this.measured) {
      this.total.usd = (this.total.usd ?? 0) + usage.usd;
    }
  }

  /** True once any call has gone unpriced; sticky for the tracker's lifetime. */
  isMeasured(): boolean {
    return this.measured;
  }

  budgetExceeded(): boolean {
    if (this.budget.maxUsd === undefined) return false;
    // An unmeasured total can never reach a ceiling — spec: StopAtBudget
    // requires cost_usd != null.
    if (!this.measured) return false;
    return (this.total.usd ?? 0) >= this.budget.maxUsd;
  }

  /**
   * A budget the caller set that the engine could never enforce: a ceiling
   * was asked for, but nothing measured the spend to compare against it.
   * Spec: LanguageResult.budget_unenforceable.
   */
  budgetUnenforceable(): boolean {
    return this.budget.maxUsd !== undefined && !this.measured;
  }
}
