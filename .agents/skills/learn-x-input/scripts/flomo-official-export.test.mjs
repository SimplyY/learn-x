import { test } from "node:test";
import assert from "node:assert/strict";
import { assertCompleteFlomoExportSnapshot, parseOfficialFlomoHtml } from "./lib/flomo-official-export.mjs";
import { buildOfficialExportWeek } from "./collect-flomo-export-week.mjs";
import { exportFixture } from "./flomo-official-export.fixture.mjs";

const memo = (body, time = "2026-12-06 16:04:27") => `<div class="memo" data-tags='["sample"]'><div class="time">${time}</div><div class="content">${body}</div><div class="files"></div></div>`;
const page = (body) => `<div class="memos">${body}</div>`;

test("preserves identical same-second notes without inventing native identities", () => {
  const result = parseOfficialFlomoHtml(page(memo("<p>same</p>") + memo("<p>same</p>") + memo("<p>other</p>")));
  assert.equal(result.records.length, 3);
  assert.deepEqual(result.records.map((r) => r.body), ["same", "same", "other"]);
  assert.ok(result.records.every((r) => !("memoId" in r) && !("url" in r) && r.pinState === "unknown"));
});

test("reads formatting wrappers and omits media while keeping line breaks and links", () => {
  const result = parseOfficialFlomoHtml(page(`<b>${memo('<p>line<br>two <a href="https://example.test/">link</a></p><img src="x">')}</b>`));
  assert.equal(result.records[0].body, "line\ntwo link (https://example.test/)");
  assert.equal(result.records[0].mediaOmitted, true);
  assert.throws(() => parseOfficialFlomoHtml(page(`<b>unexpected${memo("x")}</b>`)), /entry-unknown/);
});

test("keeps ordered, unordered and nested list items distinct", () => {
  const [record] = parseOfficialFlomoHtml(page(memo('<ol start="2"><li>one<ul><li>child</li></ul></li><li>two</li></ol>'))).records;
  assert.match(record.body, /^2\. one\n(?:  )+- child\n3\. two$/);
});

test("rejects invalid time and malformed metadata", () => {
  assert.throws(() => parseOfficialFlomoHtml(page(memo("a", "2026-02-30 00:00:00"))), /time-invalid/);
  assert.throws(() => parseOfficialFlomoHtml('<div class="memos"><div class="memo"><div class="time">2026-12-06 16:04:27</div><div class="content">a</div></div></div>'), /tags-invalid/);
  assert.throws(() => parseOfficialFlomoHtml(page("<section>other</section>")), /entry-unknown/);
});

test("accepts a fully bound synthetic evidence fixture without pretending it is a scan", () => {
  const snapshot = exportFixture();
  assert.equal(assertCompleteFlomoExportSnapshot(snapshot), snapshot);
  assert.equal(snapshot.sourceMode, "flomo-official-export");
  assert.equal("termination" in snapshot, false);
});

test("unknown pin state does not invalidate coverage but prevents weekly publication", () => {
  const snapshot = structuredClone(exportFixture());
  delete snapshot.exportEvidence.pin;
  assert.equal(assertCompleteFlomoExportSnapshot(snapshot), snapshot);
  assert.ok(snapshot.records.every((record) => record.pinState === "unknown"));
  assert.throws(() => buildOfficialExportWeek(snapshot, { week: "2026-W48" }), /flomo-export-pin-unproven/);
  snapshot.exportEvidence.pin = { complete: false };
  assert.throws(() => assertCompleteFlomoExportSnapshot(snapshot), /flomo-export-pin-unproven/);
});

test("does not accept fabricated native identity fields in export records", () => {
  for (const field of ["memoId", "url"]) {
    const snapshot = structuredClone(exportFixture());
    snapshot.records[0][field] = "synthetic";
    assert.throws(() => assertCompleteFlomoExportSnapshot(snapshot), /flomo-export-record-invalid/);
  }
});

test("does not assert historical identity without a verified ledger", () => {
  for (const mutate of [
    (record) => { record.identityStatus = "matched"; },
    (record) => { record.historyUsable = true; },
  ]) {
    const snapshot = structuredClone(exportFixture());
    mutate(snapshot.records[0]);
    assert.throws(() => assertCompleteFlomoExportSnapshot(snapshot), /flomo-export-record-invalid/);
  }
});

test("equal counts alone cannot prove coverage or unchanged source", () => {
  for (const mutate of [
    (s) => { delete s.exportEvidence.source; },
    (s) => { s.exportEvidence.source.versionAfter = "changed"; },
    (s) => { s.exportEvidence.source.kind = "export-derived-count"; },
    (s) => { s.exportEvidence.source.countAfter += 1; },
    (s) => { s.exportEvidence.download.completed = false; },
    (s) => { s.exportEvidence.time.verified = false; },
    (s) => { s.exportEvidence.fidelity.identityBound = false; },
  ]) {
    const snapshot = structuredClone(exportFixture()); mutate(snapshot);
    assert.throws(() => assertCompleteFlomoExportSnapshot(snapshot));
  }
});

test("rejects tampered body, identity collision, and changed evidence binding", () => {
  const body = structuredClone(exportFixture()); body.records[0].body = "edited";
  assert.throws(() => assertCompleteFlomoExportSnapshot(body), /record-invalid/);
  const ids = structuredClone(exportFixture()); ids.records.push({ ...ids.records[0] });
  ids.coverage.expectedCount = ids.coverage.observedCount = ids.exportEvidence.source.countBefore = ids.exportEvidence.source.countAfter = 2;
  assert.throws(() => assertCompleteFlomoExportSnapshot(ids), /record-invalid/);
  const mismatch = structuredClone(exportFixture()); mismatch.exportEvidence.fidelity.bodyLength += 1;
  assert.throws(() => assertCompleteFlomoExportSnapshot(mismatch), /body-invalid/);
});
