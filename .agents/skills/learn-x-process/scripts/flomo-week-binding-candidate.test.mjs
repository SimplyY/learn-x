import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { exportFixture } from "../../learn-x-input/scripts/flomo-official-export.fixture.mjs";
import { buildOfficialExportWeek } from "../../learn-x-input/scripts/collect-flomo-export-week.mjs";
import { readFlomoWeekBindingCandidate } from "./flomo-week-binding-candidate.mjs";

const hash = (x) => createHash("sha256").update(x).digest("hex");
const generationId = "123e4567-e89b-42d3-a456-426614174004";
async function setup(t, week = "2026-W49") {
  const repoRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "flomo-week-binding-")));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const root = path.join(repoRoot, "04_output/_dist/flomo-review/online-full");
  await mkdir(path.join(root, "week-bindings"), { recursive: true, mode: 0o700 });
  await mkdir(path.join(root, "snapshots"), { mode: 0o700 });
  const snapshot = exportFixture(), built = buildOfficialExportWeek(snapshot, { week });
  const snapshotBytes = Buffer.from(JSON.stringify(snapshot));
  const md = built.status === "ready" ? Buffer.from(built.markdown) : null;
  const binding = { schemaVersion: 1, phase: "committed", week, generationId, snapshotId: snapshot.snapshotId,
    capturedAt: snapshot.capturedAt, snapshotSha256: hash(snapshotBytes), markdownSha256: md && hash(md), status: built.status, count: built.count };
  const bindingPath = path.join(root, "week-bindings", `${week}.json`);
  const snapshotPath = path.join(root, "snapshots", `${snapshot.snapshotId}.json`);
  await writeFile(snapshotPath, snapshotBytes, { mode: 0o600 });
  await writeFile(bindingPath, JSON.stringify(binding), { mode: 0o600 });
  const status = { status: built.status, count: built.count, summary: built.summary };
  const read = () => readFlomoWeekBindingCandidate({ repoRoot, week, status, markdown: md });
  return { root, binding, bindingPath, snapshotPath, status, read };
}

test("W49 bound snapshot survives a newer active pointer", async (t) => {
  const x = await setup(t);
  await writeFile(path.join(x.root, "storage-mode.json"), JSON.stringify({ activeSnapshotId: "a-different-generation" }), { mode: 0o600 });
  assert.equal((await x.read()).snapshot.snapshotId, x.binding.snapshotId);
});

test("uncommitted, wrong week or modified snapshot fail closed", async (t) => {
  const x = await setup(t);
  for (const update of [{ phase: "prepared" }, { week: "2026-W50" }]) {
    await writeFile(x.bindingPath, JSON.stringify({ ...x.binding, ...update }));
    await assert.rejects(x.read());
  }
  await writeFile(x.bindingPath, JSON.stringify(x.binding));
  await writeFile(x.snapshotPath, "{}");
  await assert.rejects(x.read(), /snapshot-mismatch/);
});

test("mismatched weekly contents or sidecar cannot validate", async (t) => {
  const x = await setup(t);
  x.status.count++;
  await assert.rejects(x.read(), /generation-mismatch/);
  x.status.count--;
  const b = { ...x.binding, markdownSha256: "0".repeat(64) };
  await writeFile(x.bindingPath, JSON.stringify(b));
  await assert.rejects(x.read(), /markdown-mismatch/);
});

test("trusted empty is accepted without old weekly bytes", async (t) => {
  const x = await setup(t, "2026-W48");
  assert.equal((await x.read()).generationId, generationId);
  const readOld = () => readFlomoWeekBindingCandidate({ repoRoot: path.resolve(x.root, "../../../.."), week: "2026-W48", status: x.status, markdown: Buffer.from("stale") });
  await assert.rejects(readOld());
});

test("untrusted snapshot symlink or permissive private file rejected", async (t) => {
  const x = await setup(t);
  const original = await readFile(x.snapshotPath);
  const other = path.join(x.root, "snapshots", "other.json");
  await writeFile(other, original, { mode: 0o600 });
  await rm(x.snapshotPath);
  await symlink(other, x.snapshotPath);
  await assert.rejects(x.read());
  await rm(x.snapshotPath);
  await writeFile(x.snapshotPath, original, { mode: 0o600 });
  await chmod(x.snapshotPath, 0o644);
  await assert.rejects(x.read(), /unsafe-file/);
});
