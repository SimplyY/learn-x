import test from "node:test";
import assert from "node:assert/strict";
import { exportFixture, syntheticPinEvidence } from "./flomo-official-export.fixture.mjs";
import { buildOfficialExportWeek } from "./collect-flomo-export-week.mjs";
import { createFlomoExportSnapshot, parseOfficialFlomoHtml } from "./lib/flomo-official-export.mjs";

test("official export week is tied to its snapshot and never invents scan or memo links", () => {
  const snapshot = exportFixture();
  const week = buildOfficialExportWeek(snapshot, { week: "2026-W49" });
  assert.equal(week.count, 1);
  assert.equal(week.status, "ready");
  assert.match(week.markdown, /来源类型：Flomo 官方全库导出/);
  assert.match(week.markdown, new RegExp(`活动快照 ID：${snapshot.snapshotId}`));
  assert.match(week.markdown, /## 2026-12-06 16:04:27/);
  assert.doesNotMatch(week.markdown, /完整扫描|分页|memo_id|v\.flomoapp\.com/);
});

test("unverified or inconsistent evidence cannot produce a weekly candidate", () => {
  const snapshot = exportFixture();
  snapshot.exportEvidence.source.versionAfter = "changed";
  assert.throws(() => buildOfficialExportWeek(snapshot, { week: "2026-W49" }), /coverage-unproven/);
});

test("an elapsed capture can prove zero target-week records without fabricating a scan", () => {
  const week = buildOfficialExportWeek(exportFixture(), { week: "2026-W48" });
  assert.equal(week.status, "empty");
  assert.equal(week.count, 0);
  assert.match(week.markdown, /截至快照采集时间/);
  assert.doesNotMatch(week.markdown, /分页|完整扫描/);
});

test("an ended week cannot be satisfied by a snapshot captured before week end", () => {
  const snapshot = exportFixture();
  snapshot.capturedAt = "2026-12-06T10:10:00.000Z";
  snapshot.exportEvidence.download.startedAt = "2026-12-06T10:09:00.000Z";
  snapshot.exportEvidence.source.beforeAt = "2026-12-06T10:08:00.000Z";
  snapshot.exportEvidence.source.afterAt = "2026-12-06T10:11:00.000Z";
  snapshot.exportEvidence.pin.beforeAt = "2026-12-06T10:08:30.000Z";
  snapshot.exportEvidence.pin.afterAt = "2026-12-06T10:10:30.000Z";
  assert.throws(() => buildOfficialExportWeek(snapshot, { week: "2026-W49", now: new Date("2026-12-07T20:00:00+08:00") }), /week-incomplete/);
  const week = buildOfficialExportWeek(snapshot, { week: "2026-W49", now: new Date("2026-12-06T20:00:00+08:00") });
  assert.match(week.summary, new RegExp(snapshot.snapshotId));
});

test("weekly candidate retains two identical same-second records", () => {
  const source = exportFixture();
  const memo = `<div class="memo" data-tags='[]'><div class="time">2026-12-06 16:04:27</div><div class="content"><p>same</p></div></div>`;
  const parsed = parseOfficialFlomoHtml(`<div class="memos">${memo}${memo}</div>`);
  const records = parsed.records.map((record, index) => ({ ...record, localId: `123e4567-e89b-42d3-a456-42661417400${index}`, identityStatus: "ambiguous" }));
  const snapshot = createFlomoExportSnapshot({ parsed, records, capturedAt: source.capturedAt, snapshotId: source.snapshotId,
    download: source.exportEvidence.download,
    source: { ...source.exportEvidence.source, countBefore: 2, countAfter: 2 },
    time: source.exportEvidence.time,
    pin: syntheticPinEvidence(parsed, records),
    fidelity: { ...source.exportEvidence.fidelity, recordIndex: 0, bodyHash: records[0].bodyHash, bodyLength: records[0].body.length } });
  const week = buildOfficialExportWeek(snapshot, { week: "2026-W49" });
  assert.equal(week.count, 2);
  assert.equal((week.markdown.match(/^## 2026-12-06 16:04:27$/gm) || []).length, 2);
});
