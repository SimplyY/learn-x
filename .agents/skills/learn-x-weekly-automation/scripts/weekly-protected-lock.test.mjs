import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { recordWeeklyStage } from "./weekly-retry-supervisor.mjs";

test("a dead owner with unverified TaskSpace termination cannot have its lock reaped", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "learn-x-protected-lock-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "03_input/weekly/2026-W40");
  await mkdir(dir, { recursive: true });
  const lock = path.join(dir, "_weekly-retry-state.lock");
  const original = JSON.stringify({ pid: 2147483647, token: "synthetic", reapPolicy: "taskspace-termination-required-v1" });
  await writeFile(lock, original);
  const result = await recordWeeklyStage({ week: "2026-W40", stage: "preprocess", durationMs: 1, repoRoot: root });
  assert.equal(result.skipped, "supervisor-already-running");
  assert.equal(await readFile(lock, "utf8"), original);
});

test("ordinary dead-owner state locks keep the existing recovery behavior", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "learn-x-ordinary-lock-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "03_input/weekly/2026-W40");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "_weekly-retry-state.lock"), JSON.stringify({ pid: 2147483647, token: "synthetic" }));
  const result = await recordWeeklyStage({ week: "2026-W40", stage: "preprocess", durationMs: 1, repoRoot: root });
  assert.equal(result.stage, "preprocess");
});
