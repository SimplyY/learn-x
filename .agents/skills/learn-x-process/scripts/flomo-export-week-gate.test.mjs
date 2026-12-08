import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { exportFixture } from "../../learn-x-input/scripts/flomo-official-export.fixture.mjs";
import { buildOfficialExportWeek } from "../../learn-x-input/scripts/collect-flomo-export-week.mjs";
import { validateWeeklyProcessInputs } from "./generate-weekly-process-pack.mjs";

test("week gate checks active export, same snapshot output and status; tampering fails", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "learn-x-export-gate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const snapshot = exportFixture(), week = "2026-W49", built = buildOfficialExportWeek(snapshot, { week });
  const storage = path.join(root, "04_output/_dist/flomo-review/online-full");
  const weekly = path.join(root, "03_input/weekly", week);
  await mkdir(path.join(storage, "snapshots"), { recursive: true, mode: 0o700 });
  await mkdir(weekly, { recursive: true });
  await writeFile(path.join(storage, "snapshots/export.json"), JSON.stringify(snapshot), { mode: 0o600 });
  await writeFile(path.join(storage, "storage-mode.json"), JSON.stringify({ schemaVersion: 1, sourceMode: snapshot.sourceMode, activeSnapshotId: snapshot.snapshotId, activeSnapshotPath: "snapshots/export.json" }), { mode: 0o600 });
  const file = path.join(weekly, "flomo.md");
  await writeFile(file, built.markdown);
  const payload = { files: [{ path: `03_input/weekly/${week}/flomo.md` }], sourceStatuses: { flomo: { status: built.status, count: built.count, summary: built.summary } } };
  const flomoIssues = async () => (await validateWeeklyProcessInputs({ week, repoRoot: root, payload })).filter((issue) => issue.includes("Flomo"));
  assert.deepEqual(await flomoIssues(), []);
  await writeFile(file, built.markdown.replace("synthetic body", "changed body"));
  assert.ok((await flomoIssues()).some((issue) => issue.includes("不一致")));
  await writeFile(file, built.markdown);
  payload.sourceStatuses.flomo.summary = payload.sourceStatuses.flomo.summary.replace(snapshot.snapshotId, "123e4567-e89b-42d3-a456-426614174003");
  assert.ok((await flomoIssues()).some((issue) => issue.includes("不一致")));

  const emptyWeek = "2026-W48", empty = buildOfficialExportWeek(snapshot, { week: emptyWeek });
  const emptyPayload = { files: [], sourceStatuses: { flomo: { status: empty.status, count: empty.count, summary: empty.summary } } };
  const emptyIssues = async () => (await validateWeeklyProcessInputs({ week: emptyWeek, repoRoot: root, payload: emptyPayload })).filter((issue) => issue.includes("Flomo"));
  assert.deepEqual(await emptyIssues(), []);
  emptyPayload.sourceStatuses.flomo.summary = empty.summary.replace(snapshot.snapshotId, "123e4567-e89b-42d3-a456-426614174003");
  assert.ok((await emptyIssues()).some((issue) => issue.includes("不一致")));
});
