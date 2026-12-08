import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runWeeklyRetrySupervisor } from "./weekly-retry-supervisor.mjs";

async function scenario(t, contents, { ageMs = 0 } = {}) {
  const repoRoot = await mkdtemp(path.join(os.tmpdir(), "flomo-export-queue-proof-"));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const weekRoot = path.join(repoRoot, "03_input", "weekly");
  await mkdir(weekRoot, { recursive: true });
  const lockPath = path.join(weekRoot, ".browser-queue.lock");
  await writeFile(lockPath, contents, { mode: 0o600 });
  if (ageMs) { const old = new Date(Date.now() - ageMs); await utimes(lockPath, old, old); }
  let now = Date.parse("2026-10-05T01:00:00Z"), collectorCalls = 0, replacement = null;
  await runWeeklyRetrySupervisor({
    week: "2026-W40", mode: "manual", sourceId: "flomo", singleAttempt: true, skipPreparation: true,
    automationId: "synthetic-test", repoRoot, maxDurationMs: 1000,
    now: () => now, sleep: async (ms) => { now += ms; }, readOutcome: async () => null,
    runSource: async () => {
      collectorCalls++;
      replacement = await readFile(lockPath, "utf8");
      return { status: "failed", error: "synthetic-stop" };
    }
  });
  const remaining = await readFile(lockPath, "utf8").catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return { collectorCalls, replacement, remaining };
}

const owner = { pid: 2147483647, token: "synthetic-dead-owner", createdAt: "2026-10-05T00:00:00Z" };

test("protected export lock with dead owner is not reclaimed", async (t) => {
  const raw = JSON.stringify({ ...owner, reapPolicy: "taskspace-termination-required-v1" });
  const result = await scenario(t, raw);
  assert.equal(result.collectorCalls, 0);
  assert.equal(result.remaining, raw);
});

test("legacy browser queue lock with dead parent remains held without task termination evidence", async (t) => {
  const raw = JSON.stringify(owner);
  const result = await scenario(t, raw);
  assert.equal(result.collectorCalls, 0);
  assert.equal(result.remaining, raw);
});

for (const [name, raw] of [["empty", ""], ["truncated", '{"pid":2147483647,']]) {
  test(`old ${name} browser queue lock is not reclaimed without owner evidence`, async (t) => {
    const result = await scenario(t, raw, { ageMs: 120000 });
    assert.equal(result.collectorCalls, 0);
    assert.equal(result.remaining, raw);
  });
}
