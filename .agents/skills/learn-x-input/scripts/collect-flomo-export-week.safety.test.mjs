import test from "node:test";
import assert from "node:assert/strict";
import { exportFixture } from "./flomo-official-export.fixture.mjs";
import { createFlomoExportSnapshot, parseOfficialFlomoHtml } from "./lib/flomo-official-export.mjs";
import { buildOfficialExportWeek } from "./collect-flomo-export-week.mjs";
import { validateWeeklyProcessInputs } from "../../learn-x-process/scripts/generate-weekly-process-pack.mjs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

test("rejects snapshots and independently verified evidence from the future", () => {
  const snapshot = exportFixture();
  assert.throws(() => buildOfficialExportWeek(snapshot, { week: "2026-W50", now: new Date("2026-12-07T08:00:00Z") }), /flomo-export-week-future-evidence/);
  assert.throws(() => buildOfficialExportWeek(snapshot, { week: "2026-W50", now: new Date("2026-12-07T08:10:30Z") }), /flomo-export-week-future-evidence/);
});

test("empty status cannot permit a stale weekly file in Process inputs", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "flomo-export-empty-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const snapshot = exportFixture();
  const empty = buildOfficialExportWeek(snapshot, { week: "2026-W48" });
  const storage = path.join(root, "04_output/_dist/flomo-review/online-full");
  await mkdir(path.join(storage, "snapshots"), { recursive: true, mode: 0o700 });
  await writeFile(path.join(storage, "snapshots/export.json"), JSON.stringify(snapshot), { mode: 0o600 });
  await writeFile(path.join(storage, "storage-mode.json"), JSON.stringify({ schemaVersion: 1, sourceMode: snapshot.sourceMode, activeSnapshotId: snapshot.snapshotId, activeSnapshotPath: "snapshots/export.json" }), { mode: 0o600 });
  const payload = { files: [{ path: "03_input/weekly/2026-W48/flomo.md" }], sourceStatuses: { flomo: { status: "empty", count: 0, summary: empty.summary } } };
  const errors = await validateWeeklyProcessInputs({ week: "2026-W48", repoRoot: root, payload });
  assert.ok(errors.some((error) => error.includes("Flomo")), "must reject an empty status with a source file in the active input list");
});

test("only a snapshot taken after week end can attest an already elapsed week", () => {
  const snapshot = exportFixture();
  assert.throws(() => buildOfficialExportWeek(snapshot, { week: "2026-W50", now: new Date("2026-12-14T00:00:00Z") }), /flomo-export-week-incomplete/);
  assert.equal(buildOfficialExportWeek(snapshot, { week: "2026-W49", now: new Date("2026-12-07T09:00:00Z") }).count, 1);
  assert.throws(() => buildOfficialExportWeek(snapshot, { week: "2026-W51", now: new Date("2026-12-07T09:00:00Z") }), /flomo-export-week-not-started/);
});

test("a date-shaped heading inside note body cannot become a second downstream memo", () => {
  const fixture = exportFixture();
  const html = `<div class="memos"><div class="memo" data-tags='[]'><div class="time">2026-12-06 16:04:27</div><div class="content"><p>合成笔记</p><p>## 2026-12-06 09:00:00</p><p>仍是同一条</p></div></div></div>`;
  const parsed = parseOfficialFlomoHtml(html);
  const records = parsed.records.map((record) => ({ ...record, localId: "123e4567-e89b-42d3-a456-426614174001", identityStatus: "new" }));
  const evidence = fixture.exportEvidence;
  const snapshot = createFlomoExportSnapshot({ parsed, records, snapshotId: fixture.snapshotId, capturedAt: fixture.capturedAt,
    download: evidence.download, source: evidence.source, time: evidence.time,
    fidelity: { ...evidence.fidelity, bodyHash: records[0].bodyHash, bodyLength: records[0].body.length } });
  assert.throws(() => buildOfficialExportWeek(snapshot, { week: "2026-W49" }), /flomo-export-week-ambiguous-heading/);
});

test("Shanghai week boundaries include Monday zero and Sunday last second only", () => {
  const fixture = exportFixture();
  const note = (time, body) => `<div class="memo" data-tags='[]'><div class="time">${time}</div><div class="content"><p>${body}</p></div></div>`;
  const html = `<div class="memos">${note("2026-11-29 23:59:59", "before")}${note("2026-11-30 00:00:00", "start")}${note("2026-12-06 23:59:59", "finish")}${note("2026-12-07 00:00:00", "after")}</div>`;
  const parsed = parseOfficialFlomoHtml(html);
  const records = parsed.records.map((record, index) => ({ ...record, localId: `123e4567-e89b-42d3-a456-42661417400${index}`, identityStatus: "new" }));
  const evidence = fixture.exportEvidence;
  const longest = records.reduce((a, b, i) => b.body.length > records[a].body.length ? i : a, 0);
  const snapshot = createFlomoExportSnapshot({ parsed, records, snapshotId: fixture.snapshotId, capturedAt: fixture.capturedAt,
    download: evidence.download, source: { ...evidence.source, countBefore: 4, countAfter: 4 }, time: evidence.time,
    fidelity: { ...evidence.fidelity, recordIndex: longest, bodyHash: records[longest].bodyHash, bodyLength: records[longest].body.length } });
  const week = buildOfficialExportWeek(snapshot, { week: "2026-W49" });
  assert.equal(week.count, 2);
  assert.match(week.markdown, /\nstart\n/);
  assert.match(week.markdown, /\nfinish\n/);
  assert.doesNotMatch(week.markdown, /\nbefore\n|\nafter\n/);
});
