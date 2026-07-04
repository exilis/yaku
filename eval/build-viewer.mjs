// Build a self-contained interactive HTML viewer for the yaku eval results.
//
// Combines:
//   - eval/out/report.json (performance metrics)
//   - the original source records (for source text per field)
//   - eval/out/<id>.<lang>.json (translated records)
// into one embedded dataset, and writes eval/out/viewer.html — a single static
// file (no server, no network) with a metrics dashboard + field-by-field
// source/translation comparison.

import { readFileSync, writeFileSync } from "node:fs";
import { selectSegments } from "./select-fields.mjs";

const OUT_DIR = "eval/out";
const SRC_DIR = process.argv[2] ?? "/tmp/opencode/activities/activities_split";
// Single source of truth for the viewer markup — shared with
// build-viewer-partial.mjs so the two can't drift.
const TEMPLATE = readFileSync(
  new URL("./viewer-template.html", import.meta.url),
  "utf8",
);

const report = JSON.parse(readFileSync(`${OUT_DIR}/report.json`, "utf8"));
const langs = report.langs;

// Read a value at a dotted path (numeric parts = array indices).
function getByPath(obj, dotted) {
  const parts = dotted.split(".");
  let cur = obj;
  for (const p of parts) {
    if (cur == null) return undefined;
    cur = cur[/^\d+$/.test(p) ? Number(p) : p];
  }
  return cur;
}

// Build the per-field comparison rows for each record.
const records = [];
for (const rec of report.records) {
  const id = rec.id;
  const source = JSON.parse(readFileSync(`${SRC_DIR}/${id}.json`, "utf8"));
  const segs = selectSegments(source);
  const translated = {};
  for (const lang of langs) {
    translated[lang] = JSON.parse(
      readFileSync(`${OUT_DIR}/${id}.${lang}.json`, "utf8"),
    );
  }
  const fields = segs.map((s) => {
    const row = { id: s.id, role: s.role, source: s.text, translations: {} };
    for (const lang of langs) {
      row.translations[lang] = getByPath(translated[lang], s.id) ?? "";
    }
    return row;
  });
  records.push({
    id,
    title: source?.data?.title ?? id,
    metrics: rec,
    fields,
  });
}

const dataset = {
  generatedAt: new Date().toISOString(),
  model: report.model,
  langs,
  totals: report.totals,
  records,
};

const json = JSON.stringify(dataset);

const html = renderHtml(json);
writeFileSync(`${OUT_DIR}/viewer.html`, html);
console.log(
  `wrote ${OUT_DIR}/viewer.html (${(html.length / 1024).toFixed(1)} KB, ${records.length} records, ${langs.join("+")})`,
);

function renderHtml(dataJson) {
  // The embedded data is parsed from a JSON <script> block; escape any
  // </script> sequence in the content so it can't break out of the tag, and
  // use a function replacer so `$` sequences in the JSON aren't interpreted.
  const safe = dataJson.replace(/<\/script>/gi, "<\\/script>");
  return TEMPLATE.replace("__DATA__", () => safe);
}
