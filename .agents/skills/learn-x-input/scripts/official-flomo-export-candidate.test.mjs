import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { defaultFlomoPrivateDataRoot } from "./lib/flomo-full-snapshot.mjs";
import { ExportAttemptError, exportFlomoOnce, prepareExportArtifact } from "./official-flomo-export-candidate.mjs";

async function fixture(t) {
  const repoRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "flomo-export-candidate-")));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  await mkdir(defaultFlomoPrivateDataRoot(repoRoot), { recursive: true, mode: 0o700 });
  return { repoRoot, ...await prepareExportArtifact({ repoRoot }) };
}

function stubPage({ failClick = false, control = { unique: true, hasFullLabel: true } } = {}) {
  const calls = []; let deliver;
  const pending = new Promise((resolve) => { deliver = resolve; });
  const page = {
    async goto() { calls.push("navigate"); },
    async waitForSelector(selector) { calls.push(`wait:${selector}`); },
    async evaluate() { calls.push("inspect-control"); return control; },
    waitForEvent(event) { calls.push(`arm:${event}`); return pending; },
    async click(selector) {
      calls.push(`click:${selector}`);
      if (selector === ".settings-root button.el-button--text") {
        if (failClick) throw new Error("secret must not escape");
        deliver({ async saveAs(destination) { calls.push("save"); await writeFile(destination, "PK synthetic"); } });
      }
      return {};
    }
  };
  return { page, calls };
}

test("arms download before one export click and saves privately", async (t) => {
  const f = await fixture(t), { page, calls } = stubPage(), stages = [];
  const result = await exportFlomoOnce({ ...f, page, assertOwnership: async () => {}, recordStage: async (item) => stages.push(item) });
  assert.equal(result.status, "saved");
  assert.ok(calls.indexOf("arm:download") < calls.indexOf("click:.settings-root button.el-button--text"));
  assert.equal(calls.filter((call) => call === "click:.settings-root button.el-button--text").length, 1);
  assert.equal((await stat(result.outputPath)).mode & 0o777, 0o600);
  assert.equal((await stat(f.directory)).mode & 0o777, 0o700);
  assert.equal(await readFile(result.outputPath, "utf8"), "PK synthetic");
  assert.ok(stages.some((item) => item.stage === "click-dispatched"));
});

test("an ambiguous control stops before arming or clicking", async (t) => {
  const f = await fixture(t), { page, calls } = stubPage({ control: { unique: false, hasFullLabel: true } });
  await assert.rejects(exportFlomoOnce({ ...f, page, assertOwnership: async () => {} }), (error) => error instanceof ExportAttemptError && error.outcome === "not-clicked");
  assert.ok(!calls.includes("arm:download"));
});

test("DOM check requires a unique visible export button in the full-export section", async (t) => {
  const f = await fixture(t), { page, calls } = stubPage();
  const dom = new JSDOM('<div class="settings-root"><section><span>导出全部笔记</span><button class="el-button--text"><span>导出</span></button></section></div>', { runScripts: "outside-only" });
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 20, height: 20 });
  page.evaluate = async (fn) => dom.window.eval(`(${fn.toString()})()`);
  const result = await exportFlomoOnce({ ...f, page, assertOwnership: async () => {} });
  assert.equal(result.status, "saved");
  assert.equal(calls.filter((call) => call === "click:.settings-root button.el-button--text").length, 1);
  dom.window.close();
});

test("DOM check refuses a hidden duplicate button", async (t) => {
  const f = await fixture(t), { page, calls } = stubPage();
  const dom = new JSDOM('<div class="settings-root"><section><span>导出全部笔记</span><button class="el-button--text">导出</button><button class="el-button--text" style="display:none">导出</button></section></div>', { runScripts: "outside-only" });
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 20, height: 20 });
  page.evaluate = async (fn) => dom.window.eval(`(${fn.toString()})()`);
  await assert.rejects(exportFlomoOnce({ ...f, page, assertOwnership: async () => {} }), (error) => error.outcome === "not-clicked");
  assert.ok(!calls.includes("arm:download"));
  dom.window.close();
});

test("a rejected export click is uncertain and never retried", async (t) => {
  const f = await fixture(t), { page, calls } = stubPage({ failClick: true });
  await assert.rejects(exportFlomoOnce({ ...f, page, assertOwnership: async () => {} }), (error) => error instanceof ExportAttemptError && error.outcome === "unknown-do-not-retry" && !error.message.includes("secret"));
  assert.equal(calls.filter((call) => call === "click:.settings-root button.el-button--text").length, 1);
});

test("missing or lost ownership prevents browser actions", async (t) => {
  const f = await fixture(t), { page, calls } = stubPage();
  await assert.rejects(exportFlomoOnce({ ...f, page }), /contract-invalid/);
  await assert.rejects(exportFlomoOnce({ ...f, page, assertOwnership: async () => { throw new Error("lost"); } }), (error) => error.outcome === "not-clicked");
  assert.equal(calls.length, 0);
});

test("ownership lost after dispatch is uncertain and cannot be reported as saved", async (t) => {
  const f = await fixture(t), { page, calls } = stubPage();
  let checks = 0;
  await assert.rejects(exportFlomoOnce({ ...f, page, assertOwnership: async () => { if (++checks === 8) throw new Error("lost"); } }), (error) => error.outcome === "unknown-do-not-retry");
  assert.equal(calls.filter((call) => call === "click:.settings-root button.el-button--text").length, 1);
  assert.ok(!calls.includes("save"));
});

test("rejects a nonempty destination and an unrelated project path", async (t) => {
  const f = await fixture(t), { page, calls } = stubPage();
  await writeFile(f.outputPath, "existing");
  await assert.rejects(exportFlomoOnce({ ...f, page, assertOwnership: async () => {} }), (error) => error.outcome === "not-clicked");
  await assert.rejects(exportFlomoOnce({ ...f, outputPath: path.join(f.repoRoot, "unrelated"), page, assertOwnership: async () => {} }), (error) => error.outcome === "not-clicked");
  assert.equal(calls.length, 0);
});

test("unsafe private storage is rejected before export", async (t) => {
  const repoRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "flomo-export-unsafe-")));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const root = defaultFlomoPrivateDataRoot(repoRoot);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o755);
  await assert.rejects(prepareExportArtifact({ repoRoot }), /not-private/);
});

test("standalone invocation fails closed instead of starting a browser", () => {
  const file = fileURLToPath(new URL("./official-flomo-export-candidate.mjs", import.meta.url));
  assert.throws(() => execFileSync(process.execPath, [file], { stdio: "pipe" }), (error) => error.status === 2 && error.stderr.toString().includes("candidate-disabled"));
});
