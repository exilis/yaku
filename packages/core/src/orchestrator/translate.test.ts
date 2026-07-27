import { describe, it, expect } from "vitest";
import { translate } from "./translate.js";
import { MockProvider } from "../providers/mock.js";
import { SqliteTranslationMemory } from "../memory/sqlite.js";
import type { TranslationRequest } from "../schemas/index.js";
import type { LLMProvider } from "../providers/types.js";

const req: TranslationRequest = {
  sourceLang: "en",
  targetLangs: ["ja", "ko"],
  document: {
    id: "doc1",
    segments: [{ id: "title", text: "Welcome aboard now" }],
  },
  config: {
    tm: { enabled: false, fuzzy: "off", fuzzyThreshold: 0.85 },
    models: {
      translator: { provider: "mock", model: "m" },
      reviewer: { provider: "mock", model: "m" },
    },
  } satisfies TranslationRequest["config"],
};

describe("translate", () => {
  it("returns one LanguageResult per target language, each with every id", async () => {
    const provider = new MockProvider({
      translator: [
        { translations: { title: "ようこそ" } },
        { translations: { title: "환영합니다" } },
      ],
      reviewer: [
        { passed: true, confidence: { title: 0.9 }, critique: "" },
        { passed: true, confidence: { title: 0.9 }, critique: "" },
      ],
    });
    const tm = new SqliteTranslationMemory(":memory:");
    const res = await translate(req, { provider, tm });
    expect(res.results.map((r) => r.targetLang).sort()).toEqual(["ja", "ko"]);
    for (const lr of res.results) {
      expect(lr.segments.map((s) => s.id)).toEqual(["title"]);
    }
    expect(res.status).toBe("ok");
  });

  it("returns verbatim skipped for doNotTranslate segments", async () => {
    const provider = new MockProvider({
      translator: [{ translations: { body: "本文" } }],
      reviewer: [{ passed: true, confidence: { body: 0.9 }, critique: "" }],
    });
    const tm = new SqliteTranslationMemory(":memory:");
    const r2: TranslationRequest = {
      sourceLang: "en",
      targetLangs: ["ja"],
      document: {
        segments: [
          { id: "brand", text: "Acme", metadata: { doNotTranslate: true } },
          { id: "body", text: "Hello there now", metadata: { group: "g" } },
        ],
      },
      config: req.config,
    };
    const res = await translate(r2, { provider, tm });
    const brand = res.results[0]!.segments.find((s) => s.id === "brand")!;
    expect(brand.status).toBe("skipped");
    expect(brand.translatedText).toBe("Acme");
  });

  it("marks document partial when a segment fails", async () => {
    const provider = new MockProvider({
      translator: [{ translations: {} }],
      reviewer: [
        { passed: false, confidence: {}, critique: "x" },
        { passed: false, confidence: {}, critique: "x" },
        { passed: false, confidence: {}, critique: "x" },
      ],
    });
    const tm = new SqliteTranslationMemory(":memory:");
    const r3: TranslationRequest = {
      sourceLang: "en",
      targetLangs: ["ja"],
      document: { segments: [{ id: "x", text: "Hello there now" }] },
      config: {
        ...req.config,
        maxIterations: 1,
      } satisfies TranslationRequest["config"],
    };
    const res = await translate(r3, { provider, tm });
    expect(res.status).toBe("partial");
    expect(res.results[0]!.segments[0]!.status).toBe("failed");
  });

  it("flags budgetHit in summary when maxUsd budget is exceeded", async () => {
    // MockProvider reports usd:0 per call, so a maxUsd of 0 means budgetExceeded() is true
    // as soon as any cost is recorded (>= comparison). The summary should reflect budgetHit.
    const provider = new MockProvider({
      translator: [{ translations: { x: "訳" } }],
      reviewer: [{ passed: true, confidence: { x: 0.9 }, critique: "" }],
    });
    const tm = new SqliteTranslationMemory(":memory:");
    const r4: TranslationRequest = {
      sourceLang: "en",
      targetLangs: ["ja"],
      document: { segments: [{ id: "x", text: "Hello there now" }] },
      config: {
        tm: { enabled: false, fuzzy: "off", fuzzyThreshold: 0.85 },
        models: {
          translator: { provider: "mock", model: "m" },
          reviewer: { provider: "mock", model: "m" },
        },
        budget: { maxUsd: 0, onExceed: "best-so-far" },
      } satisfies TranslationRequest["config"],
    };
    const res = await translate(r4, { provider, tm });
    expect(res.results[0]!.summary.budgetHit).toBe(true);
  });

  it("summary trace omits per-iteration drafts; full trace includes them", async () => {
    const mk = () =>
      new MockProvider({
        translator: [{ translations: { t: "訳" } }],
        reviewer: [{ passed: true, confidence: { t: 0.9 }, critique: "" }],
      });
    const baseReq = (trace: "summary" | "full"): TranslationRequest => ({
      sourceLang: "en",
      targetLangs: ["ja"],
      document: { id: "d", segments: [{ id: "t", text: "Hello there now" }] },
      config: {
        trace,
        tm: { enabled: false, fuzzy: "off", fuzzyThreshold: 0.85 },
        models: {
          translator: { provider: "mock", model: "m" },
          reviewer: { provider: "mock", model: "m" },
        },
      },
    });
    const sum = await translate(baseReq("summary"), {
      provider: mk(),
      tm: new SqliteTranslationMemory(":memory:"),
    });
    const full = await translate(baseReq("full"), {
      provider: mk(),
      tm: new SqliteTranslationMemory(":memory:"),
    });
    const sumGroup = (sum.trace as { groups: Array<{ iterations: unknown }> })
      .groups[0]!;
    const fullGroup = (full.trace as { groups: Array<{ iterations: unknown }> })
      .groups[0]!;
    expect(typeof sumGroup.iterations).toBe("number"); // summarized to a count
    expect(Array.isArray(fullGroup.iterations)).toBe(true); // full detail retained
  });

  it("attaches traces collected via a per-language override even when base trace is none", async () => {
    const provider = new MockProvider({
      translator: [{ translations: { t: "訳" } }],
      reviewer: [{ passed: true, confidence: { t: 0.9 }, critique: "" }],
    });
    const req: TranslationRequest = {
      sourceLang: "en",
      targetLangs: ["ja"],
      document: { id: "d", segments: [{ id: "t", text: "Hello there now" }] },
      config: {
        trace: "none",
        perLanguage: { ja: { trace: "full" } },
        tm: { enabled: false, fuzzy: "off", fuzzyThreshold: 0.85 },
        models: {
          translator: { provider: "mock", model: "m" },
          reviewer: { provider: "mock", model: "m" },
        },
      },
    };
    const res = await translate(req, {
      provider,
      tm: new SqliteTranslationMemory(":memory:"),
    });
    const trace = res.trace as { groups: unknown[] } | undefined;
    expect(trace).toBeDefined();
    expect(trace!.groups.length).toBe(1);
  });

  // Pins non-breaking behavior (spec resolution note: "a cost-reporting
  // provider produces exactly the response it does today"). A fully-priced
  // provider must never surface the new unmeasured-cost state.
  it("an all-priced run reports usd as a number and never sets budgetUnenforceable", async () => {
    const provider = new MockProvider(
      {
        translator: [{ translations: { x: "訳" } }],
        reviewer: [{ passed: true, confidence: { x: 0.9 }, critique: "" }],
      },
      { usd: 0.02 },
    );
    const tm = new SqliteTranslationMemory(":memory:");
    const priced: TranslationRequest = {
      sourceLang: "en",
      targetLangs: ["ja"],
      document: { segments: [{ id: "x", text: "Hello there now" }] },
      config: {
        tm: { enabled: false, fuzzy: "off", fuzzyThreshold: 0.85 },
        models: {
          translator: { provider: "mock", model: "m" },
          reviewer: { provider: "mock", model: "m" },
        },
        budget: { maxUsd: 10, onExceed: "best-so-far" },
      } satisfies TranslationRequest["config"],
    };
    const res = await translate(priced, { provider, tm });
    const summary = res.results[0]!.summary;
    expect(typeof summary.cost.usd).toBe("number");
    expect(summary.cost.usd).toBeCloseTo(0.04); // translator + reviewer calls
    expect(summary.budgetHit).toBeUndefined();
    expect(summary.budgetUnenforceable).toBeUndefined();
    expect(typeof res.summary.cost.usd).toBe("number");
    expect(res.summary.budgetUnenforceable).toBeUndefined();
    // budgetUnenforceable must not appear in the serialized (JSON) response
    // at all — this is the "no new field surfaces" guarantee from the spec's
    // resolution note. (The in-memory key can exist with value `undefined`;
    // what matters is that JSON.stringify, which every surface uses to
    // respond, drops it.)
    const serialized = JSON.parse(JSON.stringify(summary));
    expect(
      Object.prototype.hasOwnProperty.call(serialized, "budgetUnenforceable"),
    ).toBe(false);
  });

  describe("unmeasured cost (spec: LeaveCostUnmeasured / budget_unenforceable)", () => {
    it("reports cost.usd as absent when the provider omits usd", async () => {
      const provider = new MockProvider(
        {
          translator: [{ translations: { x: "訳" } }],
          reviewer: [{ passed: true, confidence: { x: 0.9 }, critique: "" }],
        },
        { reportsCost: false },
      );
      const tm = new SqliteTranslationMemory(":memory:");
      const req5: TranslationRequest = {
        sourceLang: "en",
        targetLangs: ["ja"],
        document: { segments: [{ id: "x", text: "Hello there now" }] },
        config: {
          tm: { enabled: false, fuzzy: "off", fuzzyThreshold: 0.85 },
          models: {
            translator: { provider: "mock", model: "m" },
            reviewer: { provider: "mock", model: "m" },
          },
        } satisfies TranslationRequest["config"],
      };
      const res = await translate(req5, { provider, tm });
      expect(res.results[0]!.summary.cost.usd).toBeUndefined();
      expect(res.summary.cost.usd).toBeUndefined();
    });

    it("sets budgetUnenforceable when a budget is set but the provider reports no cost", async () => {
      const provider = new MockProvider(
        {
          translator: [{ translations: { x: "訳" } }],
          reviewer: [{ passed: true, confidence: { x: 0.9 }, critique: "" }],
        },
        { reportsCost: false },
      );
      const tm = new SqliteTranslationMemory(":memory:");
      const req6: TranslationRequest = {
        sourceLang: "en",
        targetLangs: ["ja"],
        document: { segments: [{ id: "x", text: "Hello there now" }] },
        config: {
          tm: { enabled: false, fuzzy: "off", fuzzyThreshold: 0.85 },
          models: {
            translator: { provider: "mock", model: "m" },
            reviewer: { provider: "mock", model: "m" },
          },
          budget: { maxUsd: 5, onExceed: "best-so-far" },
        } satisfies TranslationRequest["config"],
      };
      const res = await translate(req6, { provider, tm });
      const summary = res.results[0]!.summary;
      expect(summary.budgetUnenforceable).toBe(true);
      // The budget must never trip on an unmeasured total.
      expect(summary.budgetHit).toBeUndefined();
      expect(res.summary.budgetUnenforceable).toBe(true);
    });

    it("does not flag budgetUnenforceable when no budget was set, even if cost is unmeasured", async () => {
      const provider = new MockProvider(
        {
          translator: [{ translations: { x: "訳" } }],
          reviewer: [{ passed: true, confidence: { x: 0.9 }, critique: "" }],
        },
        { reportsCost: false },
      );
      const tm = new SqliteTranslationMemory(":memory:");
      const req7: TranslationRequest = {
        sourceLang: "en",
        targetLangs: ["ja"],
        document: { segments: [{ id: "x", text: "Hello there now" }] },
        config: {
          tm: { enabled: false, fuzzy: "off", fuzzyThreshold: 0.85 },
          models: {
            translator: { provider: "mock", model: "m" },
            reviewer: { provider: "mock", model: "m" },
          },
        } satisfies TranslationRequest["config"],
      };
      const res = await translate(req7, { provider, tm });
      expect(res.results[0]!.summary.budgetUnenforceable).toBeUndefined();
    });

    it("keeps the document-level cost.usd unmeasured when only one of two languages is unpriced (stickiness at aggregate level)", async () => {
      // translate() processes targetLangs sequentially, so the first two
      // calls (translator+reviewer) belong to "ja" and report a cost; the
      // next two belong to "ko" and omit it.
      let callCount = 0;
      const provider: {
        name: string;
        complete: (args: Parameters<MockProvider["complete"]>[0]) => Promise<{
          value: unknown;
          usage: { inputTokens: number; outputTokens: number; usd?: number };
        }>;
      } = {
        name: "mixed",
        complete: async (args) => {
          callCount++;
          const value =
            args.role === "reviewer"
              ? { passed: true, confidence: { x: 0.9 }, critique: "" }
              : { translations: { x: "訳" } };
          const parsed = args.schema.parse(value);
          const usage =
            callCount <= 2
              ? { inputTokens: 1, outputTokens: 1, usd: 0.05 }
              : { inputTokens: 1, outputTokens: 1 };
          return { value: parsed, usage };
        },
      };
      const tm = new SqliteTranslationMemory(":memory:");
      const req8: TranslationRequest = {
        sourceLang: "en",
        targetLangs: ["ja", "ko"],
        document: { segments: [{ id: "x", text: "Hello there now" }] },
        config: {
          tm: { enabled: false, fuzzy: "off", fuzzyThreshold: 0.85 },
          models: {
            translator: { provider: "mock", model: "m" },
            reviewer: { provider: "mock", model: "m" },
          },
        } satisfies TranslationRequest["config"],
      };
      const res = await translate(req8, {
        provider: provider as unknown as MockProvider,
        tm,
      });
      const ja = res.results.find((r) => r.targetLang === "ja")!;
      const ko = res.results.find((r) => r.targetLang === "ko")!;
      expect(ja.summary.cost.usd).toBeCloseTo(0.1);
      expect(ko.summary.cost.usd).toBeUndefined();
      // The document-level aggregate must not silently drop "ja"'s priced
      // figure to look like a smaller-but-complete total.
      expect(res.summary.cost.usd).toBeUndefined();
    });

    it("sets document budgetUnenforceable per the spec's disjunction when only one of two languages is unpriced", async () => {
      // Route calls to two real MockProvider instances by call order
      // (translate() processes targetLangs sequentially): "ja" gets the
      // priced provider, "ko" gets the unpriced one via mock.ts's
      // `reportsCost: false` option — a thin router over MockProvider rather
      // than a hand-rolled fake reimplementing cost/response logic.
      const priced = new MockProvider(
        {
          translator: [{ translations: { x: "訳" } }],
          reviewer: [{ passed: true, confidence: { x: 0.9 }, critique: "" }],
        },
        { usd: 0.05 },
      );
      const unpriced = new MockProvider(
        {
          translator: [{ translations: { x: "訳" } }],
          reviewer: [{ passed: true, confidence: { x: 0.9 }, critique: "" }],
        },
        { reportsCost: false },
      );
      let callCount = 0;
      const provider: LLMProvider = {
        name: "mixed",
        complete: (args) => {
          callCount++;
          const active = callCount <= 2 ? priced : unpriced;
          return active.complete(args);
        },
      };
      const tm = new SqliteTranslationMemory(":memory:");
      const req9: TranslationRequest = {
        sourceLang: "en",
        targetLangs: ["ja", "ko"],
        document: { segments: [{ id: "x", text: "Hello there now" }] },
        config: {
          tm: { enabled: false, fuzzy: "off", fuzzyThreshold: 0.85 },
          models: {
            translator: { provider: "mock", model: "m" },
            reviewer: { provider: "mock", model: "m" },
          },
          budget: { maxUsd: 10, onExceed: "best-so-far" },
        } satisfies TranslationRequest["config"],
      };
      const res = await translate(req9, { provider, tm });
      const ja = res.results.find((r) => r.targetLang === "ja")!;
      const ko = res.results.find((r) => r.targetLang === "ko")!;

      // Each language carries its own measured-or-not figure.
      expect(typeof ja.summary.cost.usd).toBe("number");
      expect(ko.summary.cost.usd).toBeUndefined();

      // Document-level cost must be absent — not a sum of the measured
      // language alone (which would read as a plausible-looking $0.1) and
      // not coerced to zero.
      expect(res.summary.cost.usd).toBeUndefined();

      // "ja" had a budget and a measured cost, so its ceiling was
      // enforceable; "ko" had the same budget but an unmeasured cost, so
      // its ceiling was not.
      expect(ja.summary.budgetUnenforceable).toBeUndefined();
      expect(ko.summary.budgetUnenforceable).toBe(true);

      // Document-level budgetUnenforceable is the disjunction across
      // languages (languages.any(l => l.budget_unenforceable)): one
      // unenforceable language is enough to set it, even though the other
      // language's budget was fine.
      expect(res.summary.budgetUnenforceable).toBe(true);
    });
  });
});
