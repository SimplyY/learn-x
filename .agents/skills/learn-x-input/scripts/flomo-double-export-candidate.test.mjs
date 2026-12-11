import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compareFlomoDoubleExportCandidate } from "./flomo-double-export-candidate.mjs";

const ids = [1, 2, 3, 4, 5].map((n) => `123e4567-e89b-42d3-a456-42661417400${n}`);
const memo = (text) => `<div class="memo" data-tags='["sample"]'><div class="time">2026-12-06 16:04:27</div><div class="content"><p>${text}</p></div></div>`;
const html = (...text) => `<div class="memos">${text.map(memo).join("")}</div>`;
const sha = (text) => createHash("sha256").update(text).digest("hex");
function fixture(a = html("same", "same", "other"), b = html("other", "same", "same")) {
  const runId = ids[0], time = (s) => `2026-12-07T08:00:0${s}.000Z`;
  const dl = (id, content, n) => ({ kind: "official-export-download-v1", runId, invocationId: id, completed: true,
    startedAt: time(n), completedAt: time(n + 1), htmlSha256: sha(content) });
  return { runId, first: { html: a, download: dl(ids[1], a, 1) }, second: { html: b, download: dl(ids[2], b, 3) },
    uiBefore: { kind: "ego-all-notes-count-observation-v1", runId, observationId: ids[3], scope: "all-notes-unfiltered", count: 3, observedAt: time(0) },
    uiAfter: { kind: "ego-all-notes-count-observation-v1", runId, observationId: ids[4], scope: "all-notes-unfiltered", count: 3, observedAt: time(5) },
    now: new Date("2026-12-08T00:00:00.000Z") };
}

test("same-second duplicates are preserved independent of ordering", () => {
  const result = compareFlomoDoubleExportCandidate(fixture());
  assert.equal(result.count, 3);
  assert.equal(result.publishable, false);
  assert.equal(result.uiEvidence, "unverified");
  assert.notEqual(result.downloadHtmlSha256[0], result.downloadHtmlSha256[1]);
});

test("equal counts do not hide an edit or equal-size replacement", () => {
  for (const second of [html("same", "same", "edited"), html("other", "same", "replacement")])
    assert.throws(() => compareFlomoDoubleExportCandidate(fixture(undefined, second)), /content-mismatch/);
});

test("multiplicity and independent count must agree", () => {
  assert.throws(() => compareFlomoDoubleExportCandidate(fixture(undefined, html("same", "other"))), /count-mismatch/);
  const f = fixture(); f.uiAfter.count = 2;
  assert.throws(() => compareFlomoDoubleExportCandidate(f), /count-mismatch/);
});

test("download content, operation identity and observation scope must bind", () => {
  for (const mutate of [
    (f) => { f.second.download.htmlSha256 = f.first.download.htmlSha256; },
    (f) => { f.second.download.invocationId = f.first.download.invocationId; },
    (f) => { f.uiAfter.observationId = f.uiBefore.observationId; },
    (f) => { f.uiBefore.scope = "filtered"; },
    (f) => { f.uiAfter.runId = ids[1]; },
    (f) => { f.second.download.completed = false; },
    (f) => { f.uiAfter.observedAt = f.first.download.startedAt; },
  ]) {
    const f = fixture(); mutate(f);
    assert.throws(() => compareFlomoDoubleExportCandidate(f));
  }
});

test("empty multisets still need two downloads and UI observations", () => {
  const f = fixture(html(), html()); f.uiBefore.count = f.uiAfter.count = 0;
  assert.equal(compareFlomoDoubleExportCandidate(f).count, 0);
  delete f.uiAfter;
  assert.throws(() => compareFlomoDoubleExportCandidate(f), /observation-invalid/);
});
