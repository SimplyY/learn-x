// Isolated read-only candidate. No publisher writes this schema yet.
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { defaultFlomoPrivateDataRoot, resolveFlomoPrivateDataRoot } from "../../learn-x-input/scripts/lib/flomo-full-snapshot.mjs";
import { assertOfficialExportWeek } from "../../learn-x-input/scripts/collect-flomo-export-week.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA = /^[a-f0-9]{64}$/;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function directory(dir) {
  const s = await lstat(dir);
  if (!s.isDirectory() || s.isSymbolicLink() || (s.mode & 0o777) !== 0o700) throw new Error("flomo-week-binding-unsafe-directory");
}

async function privateRead(file) {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const s = await handle.stat();
    if (!s.isFile() || (s.mode & 0o777) !== 0o600 || s.nlink !== 1 || s.size > 30_000_000) throw new Error("flomo-week-binding-unsafe-file");
    return await handle.readFile();
  } finally { await handle.close(); }
}

// The caller supplies already-read weekly bytes and sidecar; this candidate only
// establishes their match with an immutable snapshot and a committed generation.
// A matching receipt alone cannot prove a publisher held the lock or old writers
// were fenced; callers must separately establish those publication guarantees.
export async function readFlomoWeekBindingCandidate({ repoRoot, week, status, markdown }) {
  if (typeof week !== "string" || !/^\d{4}-W\d{2}$/.test(week)) throw new Error("flomo-week-binding-week-invalid");
  const storage = defaultFlomoPrivateDataRoot(repoRoot);
  if (await resolveFlomoPrivateDataRoot(repoRoot, storage) !== storage) throw new Error("flomo-week-binding-root-invalid");
  await directory(storage);
  const bindingDir = path.join(storage, "week-bindings"), snapshotDir = path.join(storage, "snapshots");
  await directory(bindingDir); await directory(snapshotDir);
  const bindingPath = path.join(bindingDir, `${week}.json`);
  const first = await privateRead(bindingPath);
  const b = JSON.parse(first.toString("utf8"));
  if (b.schemaVersion !== 1 || b.phase !== "committed" || b.week !== week || !UUID.test(b.generationId || "") ||
      !UUID.test(b.snapshotId || "") || !SHA.test(b.snapshotSha256 || "") ||
      !["ready", "empty"].includes(b.status) || !Number.isSafeInteger(b.count) || b.count < 0 ||
      (b.status === "ready" ? !SHA.test(b.markdownSha256 || "") : b.markdownSha256 !== null)) throw new Error("flomo-week-binding-invalid");
  // Names derive solely from a validated UUID; no manifest-controlled path.
  const snapshotBytes = await privateRead(path.join(snapshotDir, `${b.snapshotId}.json`));
  if (digest(snapshotBytes) !== b.snapshotSha256) throw new Error("flomo-week-binding-snapshot-mismatch");
  const snapshot = JSON.parse(snapshotBytes.toString("utf8"));
  if (snapshot.snapshotId !== b.snapshotId || snapshot.capturedAt !== b.capturedAt || b.status !== status?.status || b.count !== status?.count)
    throw new Error("flomo-week-binding-generation-mismatch");
  if (b.status === "ready" ? !Buffer.isBuffer(markdown) || digest(markdown) !== b.markdownSha256 : markdown != null)
    throw new Error("flomo-week-binding-markdown-mismatch");
  assertOfficialExportWeek(snapshot, { week, status, markdown: markdown?.toString("utf8") });
  if (!first.equals(await privateRead(bindingPath))) throw new Error("flomo-week-binding-changed-during-read");
  return { snapshot, generationId: b.generationId };
}
