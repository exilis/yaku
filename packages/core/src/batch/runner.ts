import type {
  TranslationRequest,
  TranslationResponse,
  SegmentResult,
  Summary,
} from "../schemas/index.js";
import { sourceHash } from "../util/hash.js";
import { translate, type TranslateDeps } from "../orchestrator/translate.js";

/** Translate multiple documents with bounded parallelism; per-document isolation. */
export async function translateBatch(
  requests: TranslationRequest[],
  deps: TranslateDeps,
  concurrency = 4,
): Promise<TranslationResponse[]> {
  const results: TranslationResponse[] = new Array(requests.length);
  let i = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, requests.length) },
    async () => {
      while (i < requests.length) {
        const idx = i++;
        try {
          results[idx] = await translate(requests[idx]!, deps);
        } catch (err) {
          results[idx] = failedResponse(requests[idx]!, err);
        }
      }
    },
  );
  await Promise.all(workers);
  return results;
}

/**
 * Fabricate a failed response for a document whose entire `translate()` call
 * threw (per-document isolation). Every requested segment appears as a
 * `failed` result carrying the error, so summaries stay accurate and callers
 * can see why the document failed.
 */
function failedResponse(
  req: TranslationRequest,
  err: unknown,
): TranslationResponse {
  const error = String(err);
  // Guard: the crash may itself be caused by a malformed request, so don't
  // trust req's shape here.
  const segments: SegmentResult[] = (req.document?.segments ?? []).map((s) => ({
    id: s.id,
    translatedText: "",
    status: "failed",
    sourceHash: sourceHash(s.text),
    error,
  }));
  const perLangSummary = (): Summary => ({
    total: segments.length,
    translated: 0,
    reused: 0,
    unchanged: 0,
    failed: segments.length,
    skipped: 0,
    iterationsTotal: 0,
    cost: { inputTokens: 0, outputTokens: 0, usd: 0 },
  });
  const targetLangs = req.targetLangs ?? [];
  return {
    status: "failed",
    sourceLang: req.sourceLang,
    results: targetLangs.map((targetLang) => ({
      targetLang,
      status: "failed" as const,
      segments,
      summary: perLangSummary(),
    })),
    summary: {
      ...perLangSummary(),
      total: segments.length * targetLangs.length,
      failed: segments.length * targetLangs.length,
    },
  };
}
