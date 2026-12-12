import { createHash, randomUUID } from "node:crypto";
import { JSDOM } from "jsdom";
import { flomoBodyHash, normalizeFlomoBody } from "./flomo-full-snapshot.mjs";

export const FLOMO_EXPORT_MODE = "flomo-official-export";
const MAX_HTML_BYTES = 20_000_000;
const MAX_RECORDS = 20_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const hashBytes = (value) => createHash("sha256").update(value).digest("hex");
const parsedRecordsHash = (records) => hashBytes(JSON.stringify(records.map(({ createdAt, timeText, body, bodyHash, tags, mediaOmitted, pinState }) =>
  ({ createdAt, timeText, body, bodyHash, tags, mediaOmitted, pinState }))));

export function flomoExportIdentityBindingsSha256(records) {
  return hashBytes(JSON.stringify(records.map(({ localId, createdAt, bodyHash }) => ({ localId, createdAt, bodyHash }))));
}

function exportTime(value) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) throw new Error("flomo-export-time-invalid");
  const epoch = Date.parse(`${text.replace(" ", "T")}+08:00`);
  if (!Number.isFinite(epoch) || new Date(epoch + 28_800_000).toISOString().slice(0, 19) !== text.replace(" ", "T")) throw new Error("flomo-export-time-invalid");
  return { timeText: text, createdAt: new Date(epoch).toISOString() };
}

function renderText(node, depth = 0) {
  if (depth > 128) throw new Error("flomo-export-content-depth-exceeded");
  if (node.nodeType === 3) return node.nodeValue;
  if (node.nodeType !== 1) return "";
  if (["SCRIPT", "STYLE", "IMG", "AUDIO", "VIDEO", "IFRAME", "OBJECT"].includes(node.tagName)) return "";
  if (node.tagName === "BR") return "\n";
  if (node.tagName === "UL" || node.tagName === "OL") {
    const items = [...node.children];
    if (items.some((item) => item.tagName !== "LI")) throw new Error("flomo-export-list-invalid");
    const startText = node.getAttribute("start") || "1";
    if (!/^\d+$/.test(startText) || Number(startText) > 1_000_000) throw new Error("flomo-export-list-invalid");
    const indent = "  ".repeat(Math.min(depth, 64));
    return items.map((item, index) => {
      const direct = [...item.childNodes].filter((child) => child.nodeType !== 1 || !["UL", "OL"].includes(child.tagName));
      const nested = [...item.children].filter((child) => ["UL", "OL"].includes(child.tagName));
      const prefix = node.tagName === "OL" ? `${Number(startText) + index}. ` : "- ";
      const content = direct.map((child) => renderText(child, depth + 1)).join("").trim();
      return `${indent}${prefix}${content}\n${nested.map((child) => `${renderText(child, depth + 1).replace(/\n+$/, "")}\n`).join("")}`;
    }).join("") + "\n";
  }
  const children = [...node.childNodes].map((child) => renderText(child, depth + 1)).join("");
  if (node.tagName === "A") {
    const href = node.getAttribute("href") || "";
    let url;
    try { url = new URL(href); } catch { return children; }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return children;
    return children.trim() === url.href ? children : `${children} (${url.href})`;
  }
  if (node.tagName === "LI") return `- ${children.trim()}\n`;
  if (["P", "DIV", "UL", "OL", "BLOCKQUOTE", "PRE"].includes(node.tagName)) return `${children}\n`;
  return children;
}

// Pure, bounded parse. JSDOM is not configured to run scripts or load resources.
// Parsing alone does not prove the source covered the library or that text is complete.
export function parseOfficialFlomoHtml(html) {
  if (typeof html !== "string" || Buffer.byteLength(html) > MAX_HTML_BYTES) throw new Error("flomo-export-html-size-invalid");
  const dom = new JSDOM(html);
  try {
    const containers = dom.window.document.querySelectorAll(".memos");
    if (containers.length !== 1) throw new Error("flomo-export-container-invalid");
    const notes = [];
    for (const node of containers[0].children) {
      if (node.classList.contains("memo")) { notes.push(node); continue; }
      // Some actual exports have a formatting wrapper around consecutive notes.
      if (node.tagName !== "B" || [...node.childNodes].some((child) => child.nodeType === 3 ? child.textContent.trim() : child.nodeType !== 1 || !child.classList.contains("memo"))) throw new Error("flomo-export-entry-unknown");
      notes.push(...node.children);
    }
    if (notes.length > MAX_RECORDS || notes.some((node) => node.querySelector(".memo"))) throw new Error("flomo-export-entries-invalid");
    const records = notes.map((node) => {
      const times = node.querySelectorAll(".time"), contents = node.querySelectorAll(".content");
      if (times.length !== 1 || contents.length !== 1) throw new Error("flomo-export-entry-invalid");
      const time = exportTime(times[0].textContent);
      let tags;
      try { tags = JSON.parse(node.getAttribute("data-tags")); } catch { throw new Error("flomo-export-tags-invalid"); }
      if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string")) throw new Error("flomo-export-tags-invalid");
      const body = normalizeFlomoBody([...contents[0].childNodes].map((node) => renderText(node)).join("").replace(/\n{3,}/g, "\n\n"));
      return { ...time, body, bodyHash: flomoBodyHash(body), tags, mediaOmitted: Boolean(node.querySelector("img,audio,video")), pinState: "unknown" };
    });
    return { sourceMode: FLOMO_EXPORT_MODE, htmlSha256: hashBytes(Buffer.from(html)), htmlBytes: Buffer.byteLength(html), recordsSha256: parsedRecordsHash(records), records };
  } finally { dom.window.close(); }
}

function date(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)) ? Date.parse(value) : NaN;
}

// The export itself does not identify pinned notes. The producer must obtain
// independent all-library pin evidence and prove its mapping to these records.
// This checks the receipt contract; it does not manufacture source evidence.
export function verifiedFlomoExportPinnedIds(snapshot) {
  const evidence = snapshot?.exportEvidence;
  const pin = evidence?.pin, source = evidence?.source, download = evidence?.download;
  const before = date(pin?.beforeAt), after = date(pin?.afterAt);
  const sourceBefore = date(source?.beforeAt), sourceAfter = date(source?.afterAt);
  const started = date(download?.startedAt), captured = date(snapshot?.capturedAt);
  if (pin?.kind !== "independent-pinned-set-v1" || pin.scope !== "all-notes" ||
      pin.complete !== true || pin.identityBound !== true || pin.invocationId !== download?.invocationId ||
      pin.recordsSha256 !== download?.recordsSha256 || pin.sourceVersion !== source?.versionAfter ||
      pin.identityBindingsSha256 !== flomoExportIdentityBindingsSha256(snapshot?.records || []) ||
      !Number.isFinite(before) || !Number.isFinite(after) || !Number.isFinite(sourceBefore) ||
      !Number.isFinite(sourceAfter) || !Number.isFinite(started) || !Number.isFinite(captured) ||
      before < sourceBefore || before > started || after < captured || after > sourceAfter || before > after ||
      !Array.isArray(pin.idsBefore) || !Array.isArray(pin.idsAfter) ||
      !Number.isSafeInteger(pin.countBefore) || pin.countBefore < 0 || pin.countBefore !== pin.idsBefore.length ||
      pin.countAfter !== pin.countBefore || pin.idsAfter.length !== pin.idsBefore.length) throw new Error("flomo-export-pin-unproven");
  const records = new Set((snapshot?.records || []).map((record) => record.localId));
  const beforeIds = new Set(pin.idsBefore), afterIds = new Set(pin.idsAfter);
  if (beforeIds.size !== pin.idsBefore.length || afterIds.size !== pin.idsAfter.length ||
      [...beforeIds].some((id) => !UUID.test(id || "") || !records.has(id) || !afterIds.has(id))) {
    throw new Error("flomo-export-pin-unproven");
  }
  // The export has no native IDs. Identical time/body records cannot be
  // individually mapped to a pinned UI entry merely by assigning local IDs.
  const groups = new Map();
  for (const record of snapshot.records) {
    const key = `${record.createdAt}\0${record.bodyHash}`;
    const group = groups.get(key) || { total: 0, pinned: 0 };
    group.total += 1;
    if (beforeIds.has(record.localId)) group.pinned += 1;
    groups.set(key, group);
  }
  if ([...groups.values()].some(({ total, pinned }) => pinned > 0 && pinned < total)) throw new Error("flomo-export-pin-unproven");
  return beforeIds;
}

// This checks the contract only; the caller must obtain receipts independently
// from the live source. A count from the export itself is not independent.
export function assertCompleteFlomoExportSnapshot(snapshot) {
  if (!snapshot || snapshot.schemaVersion !== 1 || snapshot.sourceMode !== FLOMO_EXPORT_MODE ||
      !UUID.test(snapshot.snapshotId || "") || !Array.isArray(snapshot.records) || snapshot.records.length > MAX_RECORDS) throw new Error("flomo-export-snapshot-invalid");
  const evidence = snapshot.exportEvidence, coverage = snapshot.coverage;
  const receipt = evidence?.download, source = evidence?.source, fidelity = evidence?.fidelity;
  const before = date(source?.beforeAt), started = date(receipt?.startedAt), captured = date(snapshot.capturedAt), after = date(source?.afterAt);
  if (!UUID.test(receipt?.invocationId || "") || receipt?.kind !== "official-export-download-v1" || receipt?.completed !== true ||
      !SHA256.test(receipt?.htmlSha256 || "") || !Number.isFinite(before) || !Number.isFinite(started) ||
      !Number.isFinite(captured) || !Number.isFinite(after) || before > started || started > captured || captured > after) throw new Error("flomo-export-receipt-invalid");
  if (source?.kind !== "independent-versioned-library-v1" || source.scope !== "all-notes" ||
      typeof source.versionBefore !== "string" || !source.versionBefore.trim() || source.versionBefore !== source.versionAfter ||
      !Number.isSafeInteger(source.countBefore) || source.countBefore < 0 || source.countBefore !== source.countAfter ||
      source.countAfter !== snapshot.records.length) throw new Error("flomo-export-coverage-unproven");
  if (!coverage || coverage.status !== "complete" || coverage.expectedCount !== source.countBefore ||
      coverage.observedCount !== snapshot.records.length || coverage.omittedCount !== 0) throw new Error("flomo-export-coverage-invalid");
  if (evidence?.time?.kind !== "source-creation-time-shanghai-seconds-v1" || evidence.time.verified !== true) throw new Error("flomo-export-time-unproven");
  const ids = new Set();
  for (const record of snapshot.records) {
    if (!UUID.test(record?.localId || "") || ids.has(record.localId) ||
        !["new", "ambiguous"].includes(record.identityStatus) || record.historyUsable === true || typeof record.body !== "string" ||
        Object.hasOwn(record, "memoId") || Object.hasOwn(record, "url") ||
        record.bodyHash !== flomoBodyHash(record.body) || !Array.isArray(record.tags) || record.tags.some((tag) => typeof tag !== "string") ||
        typeof record.mediaOmitted !== "boolean" || record.pinState !== "unknown") throw new Error("flomo-export-record-invalid");
    ids.add(record.localId);
    const parsed = exportTime(record.timeText);
    if (record.createdAt !== parsed.createdAt || date(record.createdAt) > captured) throw new Error("flomo-export-record-time-invalid");
  }
  if (receipt.recordsSha256 !== parsedRecordsHash(snapshot.records)) throw new Error("flomo-export-record-binding-invalid");
  // Coverage and pin knowledge are separate. Consumers that exclude pinned
  // notes must call verifiedFlomoExportPinnedIds before publishing.
  if (evidence?.pin !== undefined && evidence.pin !== null) verifiedFlomoExportPinnedIds(snapshot);
  if (snapshot.records.length) {
    if (fidelity?.kind !== "independent-longest-body-v1" || fidelity.verified !== true || fidelity.identityBound !== true ||
        !Number.isInteger(fidelity.recordIndex) || fidelity.recordIndex < 0 || fidelity.recordIndex >= snapshot.records.length) throw new Error("flomo-export-body-unproven");
    const record = snapshot.records[fidelity.recordIndex];
    if (record.bodyHash !== fidelity.bodyHash || record.body.length !== fidelity.bodyLength ||
        snapshot.records.some((other) => other.body.length > record.body.length)) throw new Error("flomo-export-body-invalid");
  }
  return snapshot;
}

export function createFlomoExportSnapshot({ parsed, records, download, source, time, fidelity, pin, snapshotId = randomUUID(), capturedAt }) {
  if (!parsed || parsed.sourceMode !== FLOMO_EXPORT_MODE || !Array.isArray(parsed.records) || !Array.isArray(records) ||
      parsed.records.length !== records.length || parsed.records.some((record, index) =>
        record.createdAt !== records[index]?.createdAt || record.timeText !== records[index]?.timeText || record.body !== records[index]?.body ||
        record.bodyHash !== records[index]?.bodyHash || JSON.stringify(record.tags) !== JSON.stringify(records[index]?.tags) ||
        record.mediaOmitted !== records[index]?.mediaOmitted || record.pinState !== records[index]?.pinState)) throw new Error("flomo-export-record-binding-invalid");
  const snapshot = { schemaVersion: 1, sourceMode: FLOMO_EXPORT_MODE, snapshotId, capturedAt, records,
    coverage: { status: "complete", expectedCount: source?.countBefore, observedCount: records.length, omittedCount: 0 },
    exportEvidence: { download: { ...download, htmlSha256: parsed.htmlSha256, recordsSha256: parsed.recordsSha256 }, source, time, fidelity, pin } };
  return assertCompleteFlomoExportSnapshot(snapshot);
}
