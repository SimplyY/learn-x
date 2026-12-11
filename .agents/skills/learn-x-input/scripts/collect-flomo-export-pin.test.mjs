import test from "node:test";
import assert from "node:assert/strict";
import { buildOfficialExportWeek } from "./collect-flomo-export-week.mjs";
import { createFlomoExportSnapshot, parseOfficialFlomoHtml } from "./lib/flomo-official-export.mjs";
import { exportFixture, syntheticPinEvidence } from "./flomo-official-export.fixture.mjs";

function twoSyntheticNotes() {
  const fixture = exportFixture();
  const memo = (body) => `<div class="memo" data-tags='[]'><div class="time">2026-12-06 16:04:27</div><div class="content"><p>${body}</p></div></div>`;
  const parsed = parseOfficialFlomoHtml(`<div class="memos">${memo("synthetic pinned note")}${memo("synthetic normal note")}</div>`);
  const records = parsed.records.map((record, index) => ({ ...record,
    localId: `123e4567-e89b-42d3-a456-42661417400${index}`, identityStatus: "new" }));
  const evidence = fixture.exportEvidence;
  return createFlomoExportSnapshot({ parsed, records, snapshotId: fixture.snapshotId, capturedAt: fixture.capturedAt,
    download: evidence.download, source: { ...evidence.source, countBefore: 2, countAfter: 2 }, time: evidence.time,
    fidelity: { ...evidence.fidelity, recordIndex: 0, bodyHash: records[0].bodyHash, bodyLength: records[0].body.length },
    pin: syntheticPinEvidence(parsed, records, [records[0].localId]) });
}

test("a separately verified pinned note is omitted while an ordinary same-second note remains", () => {
  const output = buildOfficialExportWeek(twoSyntheticNotes(), { week: "2026-W49" });
  assert.equal(output.count, 1);
  assert.doesNotMatch(output.markdown, /synthetic pinned note/);
  assert.match(output.markdown, /synthetic normal note/);
});

test("unknown, changed or unrelated pinned evidence never yields a weekly result", () => {
  for (const mutate of [
    (s) => { delete s.exportEvidence.pin; },
    (s) => { s.exportEvidence.pin.complete = false; },
    (s) => { s.exportEvidence.pin.identityBound = false; },
    (s) => { s.exportEvidence.pin.scope = "week"; },
    (s) => { s.exportEvidence.pin.invocationId = "123e4567-e89b-42d3-a456-426614174003"; },
    (s) => { s.exportEvidence.pin.recordsSha256 = "0".repeat(64); },
    (s) => { [s.records[0].localId, s.records[1].localId] = [s.records[1].localId, s.records[0].localId]; },
    (s) => { s.exportEvidence.pin.sourceVersion = "other-version"; },
    (s) => { s.exportEvidence.pin.idsAfter = []; s.exportEvidence.pin.countAfter = 0; },
    (s) => { s.exportEvidence.pin.idsAfter[0] = s.records[1].localId; },
    (s) => { s.exportEvidence.pin.idsBefore[0] = s.exportEvidence.pin.idsAfter[0] = "123e4567-e89b-42d3-a456-426614174003"; },
    (s) => { s.exportEvidence.pin.beforeAt = s.capturedAt; },
    (s) => { s.exportEvidence.pin.afterAt = s.exportEvidence.pin.beforeAt; },
  ]) {
    const snapshot = twoSyntheticNotes();
    mutate(snapshot);
    assert.throws(() => buildOfficialExportWeek(snapshot, { week: "2026-W49" }), /flomo-export-pin-unproven/);
  }
});

test("all pinned notes produce empty rather than counting a pinned note as weekly input", () => {
  const snapshot = exportFixture();
  const id = snapshot.records[0].localId;
  Object.assign(snapshot.exportEvidence.pin, { idsBefore: [id], idsAfter: [id], countBefore: 1, countAfter: 1 });
  const output = buildOfficialExportWeek(snapshot, { week: "2026-W49" });
  assert.equal(output.status, "empty");
  assert.equal(output.count, 0);
});

test("a pinned record cannot be identified from indistinguishable same-second copies", () => {
  const fixture = exportFixture();
  const memo = `<div class="memo" data-tags='[]'><div class="time">2026-12-06 16:04:27</div><div class="content"><p>synthetic duplicate</p></div></div>`;
  const parsed = parseOfficialFlomoHtml(`<div class="memos">${memo}${memo}</div>`);
  const records = parsed.records.map((record, index) => ({ ...record,
    localId: `123e4567-e89b-42d3-a456-42661417400${index}`, identityStatus: "ambiguous" }));
  const evidence = fixture.exportEvidence;
  assert.throws(() => createFlomoExportSnapshot({ parsed, records, snapshotId: fixture.snapshotId, capturedAt: fixture.capturedAt,
    download: evidence.download, source: { ...evidence.source, countBefore: 2, countAfter: 2 }, time: evidence.time,
    fidelity: { ...evidence.fidelity, recordIndex: 0, bodyHash: records[0].bodyHash, bodyLength: records[0].body.length },
    pin: syntheticPinEvidence(parsed, records, [records[0].localId]) }), /flomo-export-pin-unproven/);
});
