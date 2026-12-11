import { createHash } from "node:crypto";
import { parseOfficialFlomoHtml } from "./lib/flomo-official-export.mjs";

// Comparison only. This cannot authenticate a browser, an account or a UI
// count, and is deliberately incapable of producing a publishable receipt.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const at = (v) => typeof v === "string" && ISO.test(v) ? Date.parse(v) : NaN;
const digest = (v) => createHash("sha256").update(v).digest("hex");

function evidenceError() { throw new Error("flomo-double-export-observation-invalid"); }

function canonicalMultiset(records) {
  // Include every text-bearing field and preserve occurrence counts. IDs,
  // ordering and unknown pin state cannot establish the source's identity.
  return records.map((r) => JSON.stringify([r.createdAt, r.timeText, r.body,
    [...r.tags].sort(), r.mediaOmitted])).sort();
}

export function compareFlomoDoubleExportCandidate({ runId, first, second, uiBefore, uiAfter, now = new Date() }) {
  if (!UUID.test(runId || "") || !(now instanceof Date) || !Number.isFinite(now.getTime())) evidenceError();
  const reads = [uiBefore, uiAfter];
  for (const o of reads) {
    if (!o || o.kind !== "ego-all-notes-count-observation-v1" || o.runId !== runId ||
        !UUID.test(o.observationId || "") || o.scope !== "all-notes-unfiltered" ||
        !Number.isSafeInteger(o.count) || o.count < 0 || !Number.isFinite(at(o.observedAt))) evidenceError();
  }
  if (uiBefore.observationId === uiAfter.observationId) evidenceError();
  const exports = [first, second];
  for (const e of exports) {
    const d = e?.download;
    if (typeof e?.html !== "string" || d?.kind !== "official-export-download-v1" || d.runId !== runId ||
        !UUID.test(d.invocationId || "") || d.completed !== true || !Number.isFinite(at(d.startedAt)) ||
        !Number.isFinite(at(d.completedAt)) || at(d.startedAt) > at(d.completedAt)) evidenceError();
  }
  if (first.download.invocationId === second.download.invocationId ||
      !(at(uiBefore.observedAt) <= at(first.download.startedAt) &&
        at(first.download.completedAt) <= at(second.download.startedAt) &&
        at(second.download.completedAt) <= at(uiAfter.observedAt) && at(uiAfter.observedAt) <= now.getTime())) evidenceError();
  const parsed = exports.map((e) => parseOfficialFlomoHtml(e.html));
  for (let i = 0; i < 2; i++) {
    if (exports[i].download.htmlSha256 !== parsed[i].htmlSha256) throw new Error("flomo-double-export-download-hash-mismatch");
  }
  const count = parsed[0].records.length;
  if (uiBefore.count !== count || uiAfter.count !== count || parsed[1].records.length !== count)
    throw new Error("flomo-double-export-count-mismatch");
  const multisets = parsed.map((p) => canonicalMultiset(p.records));
  if (multisets[0].some((v, i) => v !== multisets[1][i])) throw new Error("flomo-double-export-content-mismatch");
  return {
    kind: "flomo-double-export-comparison-v1", runId,
    downloadInvocationIds: exports.map((e) => e.download.invocationId),
    downloadHtmlSha256: parsed.map((p) => p.htmlSha256),
    uiObservationIds: reads.map((o) => o.observationId), count,
    multisetSha256: digest(JSON.stringify(multisets[0])),
    uiEvidence: "unverified", publishable: false,
  };
}
