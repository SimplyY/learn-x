import { constants } from "node:fs";
import { lstat, mkdtemp, open } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertFlomoPathWithinRoot, assertPrivateFlomoStorageTree, defaultFlomoPrivateDataRoot, ensurePrivateFlomoDirectory, resolveFlomoPrivateDataRoot } from "./lib/flomo-full-snapshot.mjs";

// An integration candidate, not a standalone browser entry point. The existing
// supervisor owns the queue lock and its acquisition/recovery is not exported.
// A caller must prove exclusive queue and TaskSpace ownership for this attempt.
export async function prepareExportArtifact({ repoRoot }) {
  const expectedRoot = defaultFlomoPrivateDataRoot(repoRoot);
  const storageRoot = await resolveFlomoPrivateDataRoot(repoRoot);
  if (storageRoot !== expectedRoot) throw new Error("flomo-export-storage-root-mismatch");
  await assertPrivateFlomoStorageTree(storageRoot);
  const staging = assertFlomoPathWithinRoot(storageRoot, path.join(storageRoot, "staged"));
  await ensurePrivateFlomoDirectory(staging);
  const directory = await mkdtemp(path.join(staging, "official-export-"));
  const meta = await lstat(directory);
  if (!meta.isDirectory() || meta.isSymbolicLink() || (meta.mode & 0o777) !== 0o700) throw new Error("flomo-export-staging-not-private");
  const outputPath = assertFlomoPathWithinRoot(storageRoot, path.join(directory, "export.zip"));
  const handle = await open(outputPath, "wx", 0o600);
  await handle.close();
  return { directory, outputPath };
}

export class ExportAttemptError extends Error {
  constructor(stage, outcome) {
    super(`flomo-export-${stage}`);
    this.stage = stage;
    this.outcome = outcome;
  }
}

// Both the event listener and saveAs must live in the same ego-browser round.
// `assertOwnership` must validate the supervisor queue and TaskSpace lease; a
// boolean or an unverified lock file is not a valid implementation.
export async function exportFlomoOnce({ repoRoot, page, outputPath, assertOwnership, recordStage = async () => {}, timeoutMs = 1200000 }) {
  if (typeof repoRoot !== "string" || !path.isAbsolute(repoRoot) || !page || typeof assertOwnership !== "function" || typeof outputPath !== "string" || !path.isAbsolute(outputPath) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 1920000) throw new Error("flomo-export-contract-invalid");
  let attempted = false;
  let stage = "preflight";
  const step = async (next, fn) => {
    stage = next;
    await assertOwnership();
    await recordStage({ stage });
    return fn();
  };
  const click = async (selector, label) => {
    await page.waitForSelector(selector, { state: "visible", timeout: 15000 });
    const result = await page.click(selector, { label });
    if (result?.dialog || result?.popups?.length) throw new Error("unexpected-browser-prompt");
  };
  try {
    const expectedRoot = defaultFlomoPrivateDataRoot(repoRoot);
    const storageRoot = await resolveFlomoPrivateDataRoot(repoRoot);
    if (storageRoot !== expectedRoot) throw new Error("storage-root-mismatch");
    assertFlomoPathWithinRoot(storageRoot, outputPath);
    const parts = path.relative(storageRoot, outputPath).split(path.sep);
    if (parts.length !== 3 || parts[0] !== "staged" || !/^official-export-[A-Za-z0-9]{6}$/.test(parts[1]) || parts[2] !== "export.zip") throw new Error("artifact-path-invalid");
    await assertPrivateFlomoStorageTree(storageRoot);
    const initial = await lstat(outputPath);
    if (!initial.isFile() || initial.isSymbolicLink() || (initial.mode & 0o777) !== 0o600 || initial.size !== 0) throw new Error("artifact-invalid");
    await step("navigate", () => page.goto("https://v.flomoapp.com/mine"));
    await step("open-user-menu", () => click(".user-menu-popover .menu-trigger", "打开 Flomo 用户菜单"));
    await step("open-settings", () => click(".menu-item.account-item", "打开 Flomo 设置"));
    await step("open-import-export", () => click('.settings-root .nav-item:has-text("导入导出")', "打开导入导出设置"));
    await step("open-export-tab", () => click('.data-section-tabs button:text-is("导出笔记")', "打开笔记导出选项"));
    await step("verify-export-control", async () => {
      const state = await page.evaluate(() => {
        const root = document.querySelector(".settings-root");
        const candidates = root ? [...root.querySelectorAll("button.el-button--text")] : [];
        const matches = candidates.filter((button) => {
          const style = window.getComputedStyle(button), box = button.getBoundingClientRect();
          return button.textContent.trim() === "导出" && !button.disabled && style.visibility !== "hidden" && style.display !== "none" && box.width > 0 && box.height > 0;
        });
        const labels = root ? [...root.querySelectorAll("div,span,p,label")].filter((node) => {
          const style = window.getComputedStyle(node), box = node.getBoundingClientRect();
          return node.childElementCount === 0 && node.textContent.trim() === "导出全部笔记" && style.visibility !== "hidden" && style.display !== "none" && box.width > 0 && box.height > 0;
        }) : [];
        let ancestor = matches[0]?.parentElement;
        let hasFullLabel = false;
        while (ancestor && ancestor !== root) {
          if (labels.some((node) => ancestor.contains(node))) { hasFullLabel = true; break; }
          ancestor = ancestor.parentElement;
        }
        return { unique: candidates.length === 1 && matches.length === 1, hasFullLabel };
      });
      if (state?.unique !== true || state?.hasFullLabel !== true) throw new Error("export-control-ambiguous");
    });
    await assertOwnership();
    stage = "arm-download";
    await recordStage({ stage });
    const waiting = page.waitForEvent("download", { timeout: timeoutMs });
    waiting.catch(() => {});
    stage = "click-once";
    await recordStage({ stage });
    attempted = true;
    const receipt = await page.click(".settings-root button.el-button--text", { label: "导出全部 Flomo 笔记" });
    if (receipt?.dialog || receipt?.popups?.length) throw new Error("unexpected-browser-prompt");
    await recordStage({ stage: "click-dispatched" });
    stage = "wait-download";
    const download = await waiting;
    await assertOwnership();
    stage = "save-download";
    await download.saveAs(outputPath);
    const handle = await open(outputPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    let meta;
    try { meta = await handle.stat(); if (!meta.isFile()) throw new Error("invalid-artifact"); await handle.chmod(0o600); meta = await handle.stat(); }
    finally { await handle.close(); }
    if ((meta.mode & 0o777) !== 0o600 || meta.size <= 0) throw new Error("invalid-artifact");
    await assertOwnership();
    await recordStage({ stage: "saved", bytes: meta.size });
    return { status: "saved", bytes: meta.size, outputPath };
  } catch {
    // A failure during/after the click cannot establish whether export started.
    const outcome = attempted ? "unknown-do-not-retry" : "not-clicked";
    try { await recordStage({ stage, outcome }); } catch { /* preserve sanitized original failure */ }
    throw new ExportAttemptError(stage, outcome);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.error("flomo-export-candidate-disabled: supervisor queue and lifecycle integration required");
  process.exitCode = 2;
}
