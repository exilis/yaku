import { describe, it, expect } from "vitest";
import { CostTracker } from "./budget.js";

describe("CostTracker", () => {
  it("accumulates token usage and usd across priced calls", () => {
    const t = new CostTracker();
    t.add({ inputTokens: 10, outputTokens: 5, usd: 0 });
    t.add({ inputTokens: 3, outputTokens: 2, usd: 0.01 });
    expect(t.total.inputTokens).toBe(13);
    expect(t.total.outputTokens).toBe(7);
    expect(t.total.usd).toBeCloseTo(0.01);
    expect(t.isMeasured()).toBe(true);
  });
  it("reports budget not exceeded when under cap", () => {
    const t = new CostTracker({ maxUsd: 1 });
    t.add({ inputTokens: 1, outputTokens: 1, usd: 0.1 });
    expect(t.budgetExceeded()).toBe(false);
  });
  it("reports budget exceeded when over usd cap", () => {
    const t = new CostTracker({ maxUsd: 0.05 });
    t.add({ inputTokens: 1, outputTokens: 1, usd: 0.1 });
    expect(t.budgetExceeded()).toBe(true);
  });

  describe("unmeasured cost (spec: AccumulateReportedCost / LeaveCostUnmeasured)", () => {
    it("still accumulates token counts when a call omits usd", () => {
      const t = new CostTracker();
      t.add({ inputTokens: 10, outputTokens: 5 });
      expect(t.total.inputTokens).toBe(10);
      expect(t.total.outputTokens).toBe(5);
    });

    it("goes unmeasured (usd undefined) on the first call that omits usd", () => {
      const t = new CostTracker();
      t.add({ inputTokens: 1, outputTokens: 1 });
      expect(t.total.usd).toBeUndefined();
      expect(t.isMeasured()).toBe(false);
    });

    it("stays unmeasured even after a later call reports a cost", () => {
      const t = new CostTracker();
      t.add({ inputTokens: 1, outputTokens: 1 }); // unpriced
      t.add({ inputTokens: 1, outputTokens: 1, usd: 5 }); // priced, too late
      expect(t.total.usd).toBeUndefined();
      expect(t.isMeasured()).toBe(false);
    });

    it("never trips a budget once unmeasured, no matter how low maxUsd is", () => {
      const t = new CostTracker({ maxUsd: 0 });
      t.add({ inputTokens: 1, outputTokens: 1 }); // unpriced
      expect(t.budgetExceeded()).toBe(false);
    });

    it("reports budgetUnenforceable only when a budget was set and cost went unmeasured", () => {
      const withBudget = new CostTracker({ maxUsd: 1 });
      withBudget.add({ inputTokens: 1, outputTokens: 1 });
      expect(withBudget.budgetUnenforceable()).toBe(true);

      const noBudget = new CostTracker();
      noBudget.add({ inputTokens: 1, outputTokens: 1 });
      expect(noBudget.budgetUnenforceable()).toBe(false);

      const measuredWithBudget = new CostTracker({ maxUsd: 1 });
      measuredWithBudget.add({ inputTokens: 1, outputTokens: 1, usd: 0.1 });
      expect(measuredWithBudget.budgetUnenforceable()).toBe(false);
    });
  });
});
