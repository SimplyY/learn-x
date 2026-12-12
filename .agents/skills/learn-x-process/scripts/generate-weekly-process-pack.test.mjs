import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildFileSummaries, buildInputAuditRows, classifyWeeklyOutput, compressWeeklyProcessItems, generateWeeklyProcessPack, previousWeeklyPeriod, readPreviousWeeklyOutput, renderInputAuditTable, renderProcessPack, validateWeeklyProcessInputs } from "./generate-weekly-process-pack.mjs";
import { updateWeeklySourceStatus } from "../../learn-x-input/scripts/lib/source-status.mjs";
import { WEEKLY_SOURCE_CONFIG } from "../../learn-x-input/scripts/lib/weekly-source-config.mjs";
import { countInputChars } from "../../learn-x-input/scripts/lib/input-limits.mjs";
import { confirmManualAiReview } from "../../learn-x-weekly-automation/scripts/generate-ai-review.mjs";

test("source audit separates config groups in config order and keeps the journal as a stage prerequisite", () => {
  const payload = { selection: { path: "03_input/weekly/2026-W40" }, sourceStatuses: { daily: { status: "failed", file: "daily.md", count: 0 } }, excludedFiles: [] };
  const table = renderInputAuditTable(payload, [], { files: [] });
  const important = table.split("### 重要来源\n")[1]?.split("### 可选来源\n")[0];
  const optional = table.split("### 可选来源\n")[1];
  assert.ok(important && optional);
  for (const [group, section] of [["important", important], ["optional", optional]]) {
    const files = [...section.matchAll(/\| ([\w-]+\.md) \|/g)].map((match) => match[1]);
    assert.deepEqual(files, WEEKLY_SOURCE_CONFIG.filter((source) => source.group === group).map((source) => source.file));
  }
  assert.match(important, /\| P0 \| 🔴 \*\*失败\*\* \| 日志 \| 飞书日记 \| daily\.md/);
  assert.match(optional, /\| P0 \| 未发现 \| 日志 \| Health-X/);
  assert.match(table, /\*\*阶段前提：\*\* 飞书周记/);
  assert.doesNotMatch(important + optional, /weekly\.md/);
});

test("Pack counts final visible source bodies, embedded comparison, and its complete Unicode text separately", () => {
  const prefix = "03_input/weekly/2026-W40/";
  const items = [
    { path: `${prefix}daily.md`, title: "日记", text: "确认😀  \n两行\t", source: "daily" },
    { path: `${prefix}weekly.md`, title: "周记", text: "整篇已确认周记🧭", source: "weekly" },
    { path: `${prefix}weread.md`, title: "微信读书", text: "压缩后的核心结论".repeat(10), source: "weread" },
    { path: `${prefix}health.md`, title: "排除源", text: "这个候选未就绪，不进入正文", source: "health" },
    { path: `${prefix}absent.md`, title: "游离候选", text: "游离候选不渲染", source: "extra" }
  ];
  const payload = {
    week: "2026-W40", range: { start: "2026-09-28T00:00:00Z", end: "2026-10-05T00:00:00Z" },
    selection: { path: prefix.slice(0, -1), mode: "iso" }, generatedAt: "2026-10-05T00:00:00Z",
    stats: {}, sourceStatuses: {}, excludedFiles: [],
    files: items.slice(0, 4).map((item) => ({ path: item.path, source: item.source, rawChars: item.source === "weread" ? 240 : 1000, effectiveChars: item.source === "weread" ? 200 : 900 })),
    items: [{ ...items[0], text: "原始文本".repeat(100) }],
    preprocessing: { exclusions: [{ sourcePath: `${prefix}health.md`, reason: "候选未就绪" }] }
  };
  const files = buildFileSummaries(payload, items);
  const previousOutput = { status: "ready", week: "2026-W39", content: " \n上周对照😀\n " };
  const pack = renderProcessPack(payload, [], files, items, {
    sourceCount: 0, files: [],
    semanticFiles: [{ path: `${prefix}weread.md`, kind: "weread", sourceChars: 200, candidateChars: countInputChars(items[2].text), retainedRatio: countInputChars(items[2].text) / 200 }]
  }, previousOutput);
  const sourceChars = countInputChars("确认😀\n两行") + countInputChars(items[1].text) + countInputChars(items[2].text);
  assert.equal(files.find((file) => file.source === "daily").processChars, countInputChars("确认😀\n两行"));
  assert.match(pack, new RegExp(`- 来源正文总字符：${sourceChars}(?:\\n|$)`));
  assert.match(pack, new RegExp(`- 上周对照字符：${countInputChars(previousOutput.content.trim())}(?:\\n|$)`));
  assert.match(pack, /240 → 200 → 80（微信读书语义压缩，候选保留 40%）/);
  assert.match(pack, /微信读书语义压缩：03_input\/weekly\/2026-W40\/weread\.md 有效原文 200 字符 → 候选 80 字符，候选保留 40%。/);
  assert.match(pack, /\| 03_input\/weekly\/2026-W40\/weread\.md \| 200 \| 80 \| 80 \| 40% \|/);
  assert.equal(Number(pack.match(/- 完整 Pack 字符：(\d+)/)?.[1]), countInputChars(pack));
  assert.doesNotMatch(pack, /这个候选未就绪，不进入正文|游离候选不渲染|原始文本/);
});

test("unavailable comparison bodies and absent sources contribute zero chars", () => {
  for (const status of ["missing", "empty", "shell"]) {
    const pack = renderWeeklyPackWithComparison({ status, content: "不应计入的正文" });
    assert.match(pack, /- 来源正文总字符：0\n/);
    assert.match(pack, /- 上周对照字符：0\n/);
    assert.equal(Number(pack.match(/- 完整 Pack 字符：(\d+)/)?.[1]), countInputChars(pack));
  }
});

test("weekly Process Pack no longer embeds Action Feedback (retired, Core V1 owns weekly action review)", () => {
  const pack = renderProcessPack({
    week: "2026-W37",
    range: { start: "2026-09-14T00:00:00.000Z", end: "2026-09-20T23:59:59.999Z" },
    selection: { path: "03_input/weekly/2026-W37", mode: "iso" },
    generatedAt: "2026-09-19T00:00:00.000Z",
    stats: { fileCount: 0, itemCount: 0, uniqueItemCount: 0, duplicateCount: 0, excludedFileCount: 0 },
    sourceStatuses: {},
    files: [],
    excludedFiles: []
  }, [], [], [], { sourceCount: 0, files: [] });

  assert.match(pack, /行动与反馈直接来自第 7 节各来源材料正文/);
  assert.match(pack, /完整受治理 Weekly Output 主提示词/);
  assert.match(pack, /## 9\. 上周 Weekly Output（仅作对照）/);
  assert.doesNotMatch(pack, /Action Feedback/);
  assert.doesNotMatch(pack, /action-feedback\.md/);
  assert.doesNotMatch(pack, /常规只把本文件交给 AI Chat/);
});

test("weekly comparison selects the direct ISO predecessor across year rollover and embeds its full Output", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "learn-x-weekly-compare-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(previousWeeklyPeriod("2026-W01"), "2025-W52");
  assert.equal(previousWeeklyPeriod("2025-W01"), "2024-W52");
  assert.equal(previousWeeklyPeriod("2021-W01"), "2020-W53");

  const outputDir = path.join(root, "04_output/weekly");
  await mkdir(outputDir, { recursive: true });
  const priorOutput = "# Learn-X Weekly Output｜2025-52\n\n## 本周总览\n\n连续判断与用户补充回答。\n";
  await writeFile(path.join(outputDir, "2025-52.md"), priorOutput, "utf8");
  const baseline = await readPreviousWeeklyOutput("2026-W01", root);
  assert.equal(baseline.week, "2025-W52");
  assert.equal(baseline.status, "ready");
  assert.equal(baseline.content, priorOutput);

  const pack = renderWeeklyPackWithComparison(baseline);
  assert.match(pack, /## 9\. 上周 Weekly Output（仅作对照）/);
  assert.match(pack, /以下是上周完整 Weekly Output，只作对照/);
  assert.match(pack, /本周事实以 Process Pack 当前周材料为准/);
  assert.ok(pack.includes(priorOutput.trim()));
});

test("weekly comparison reports missing, empty, and shell baselines without falling back", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "learn-x-weekly-baseline-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outputDir = path.join(root, "04_output/weekly");
  await mkdir(outputDir, { recursive: true });
  await writeFile(path.join(outputDir, "2025-51.md"), "older week content", "utf8");

  const missing = await readPreviousWeeklyOutput("2026-W01", root);
  assert.equal(missing.status, "missing");
  assert.match(renderWeeklyPackWithComparison(missing), /2025-W52，missing；不可比较/);

  await writeFile(path.join(outputDir, "2025-52.md"), "  \n", "utf8");
  const empty = await readPreviousWeeklyOutput("2026-W01", root);
  assert.equal(empty.status, "empty");
  assert.equal(classifyWeeklyOutput(""), "empty");

  await writeFile(path.join(outputDir, "2025-52.md"), "# Learn-X Weekly Output｜2025-52\n\n> 基于 `04_output/_dist/weekly/2025-W52/` 由用户使用 AI Chat 生成正文后填入。\n", "utf8");
  const shell = await readPreviousWeeklyOutput("2026-W01", root);
  assert.equal(shell.status, "shell");
  assert.match(renderWeeklyPackWithComparison(shell), /2025-W52，shell；不可比较/);
  assert.doesNotMatch(renderWeeklyPackWithComparison(shell), /older week content/);

  const placeholderTemplate = "# Learn-X Weekly Output｜2025-52\n\n## 11. 全文核心重点纪要\n1. xx\n2. xx\n3. xx\n\n## 13. 本周问题与回答\n1. 问题：todo\n   回答：待补充\n";
  assert.equal(classifyWeeklyOutput(placeholderTemplate), "shell");
});

test("prepare mode writes only private preprocessing state; failed mandatory gates create no Pack artifacts", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "learn-x-weekly-prepare-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const week = "2026-W40";
  const weekDir = path.join(root, "03_input/weekly", week);
  const outputDir = path.join(root, "04_output/_dist/weekly", week);
  await mkdir(weekDir, { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ type: "module", scripts: {} }), "utf8");
  await writeFile(path.join(weekDir, "daily.md"), "2026-09-28\n日记有一条足够长的记录。", "utf8");

  const prepared = await generateWeeklyProcessPack({ week, repoRoot: root, prepare: true });
  assert.equal(prepared.prepared, true);
  assert.equal(prepared.preparation.requests.length, 0);
  await assert.rejects(readFile(path.join(outputDir, "input.json")), { code: "ENOENT" });
  await assert.rejects(readFile(path.join(outputDir, "process-pack.md")), { code: "ENOENT" });
  await assert.rejects(readFile(path.join(root, "04_output/weekly/2026-40.md")), { code: "ENOENT" });
  assert.ok(prepared.preparation.manifestPath.endsWith("/.preprocessing/manifest.json"));

  await assert.rejects(generateWeeklyProcessPack({ week, repoRoot: root }), /weekly-process-blocked:/);
  await assert.rejects(readFile(path.join(outputDir, "input.json")), { code: "ENOENT" });
  await assert.rejects(readFile(path.join(outputDir, "process-pack.md")), { code: "ENOENT" });
  await assert.rejects(readFile(path.join(root, "04_output/weekly/2026-40.md")), { code: "ENOENT" });
});

test("confirmed weekly journal and valid daily produce a partial Process Pack when all supplements are missing", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "learn-x-weekly-partial-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const week = "2026-W40";
  const weekDir = path.join(root, "03_input/weekly", week);
  await mkdir(weekDir, { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ type: "module", scripts: {} }), "utf8");
  await writeFile(path.join(weekDir, "daily.md"), "2026-09-28\n本周记录了一项真实行动和具体判断。", "utf8");
  await writeFile(path.join(weekDir, "weekly.md"), [
    `# 周记输入｜${week}`, `目标周：${week}`, "目标覆盖范围：2026-09-28 至 2026-10-04",
    "## 本周记录", "这是已审核确认的周记内容，保留了具体事实与反思。"
  ].join("\n\n"), "utf8");
  await updateWeeklySourceStatus({ weekRoot: weekDir, week, source: "daily", status: "ready", file: "daily.md", count: 1, summary: "目标周有日记", preservedStaleFile: false });

  await generateWeeklyProcessPack({ week, repoRoot: root, prepare: true });
  const result = await generateWeeklyProcessPack({ week, repoRoot: root });
  assert.equal(result.processPayload.week, week);
  assert.equal(result.processPayload.files.length, 2);
  assert.ok(result.processPayload.excludedSources.ai);
  const pack = await readFile(result.outputPath, "utf8");
  const shell = await readFile(path.join(root, "04_output/weekly/2026-40.md"), "utf8");
  assert.match(shell, /^# 2026-W40 Weekly Output\n/);
  assert.match(pack, /🔴 存在失败/);
  assert.match(pack, /AI 周回顾/);
  assert.match(pack, /🔴 \*\*未验收\*\*/);
});

test("a user-confirmed manual AI paste changes Stage 2 from excluded to included without rewriting ai.md", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "learn-x-weekly-manual-ai-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const week = "2026-W40";
  const weekDir = path.join(root, "03_input/weekly", week);
  await mkdir(weekDir, { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ type: "module", scripts: {} }), "utf8");
  await writeFile(path.join(weekDir, "daily.md"), "2026-09-28\n日记记录了目标周的具体经历与判断。", "utf8");
  await writeFile(path.join(weekDir, "weekly.md"), [
    `# 周记输入｜${week}`, `目标周：${week}`, "目标覆盖范围：2026-09-28 至 2026-10-04",
    "## 本周记录", "这是已审核确认的周记内容，保留了本周事实与反思。"
  ].join("\n\n"), "utf8");
  const aiText = [
    `# AI 周回顾｜${week}`, `目标回顾周期：${week}`,
    "## 具体的人和事（独立主线，优先保留）", "手动粘贴的 AI 正文，保留一个可识别的事实。",
    "## 本周议题", "用户据此形成的真实议题。",
    "## 精华议题摘要", "精华议题与判断。",
    "## 核心洞察与判断变化", "说明判断变化的证据。"
  ].join("\n\n") + "\n";
  const aiPath = path.join(weekDir, "ai.md");
  await writeFile(aiPath, aiText, "utf8");
  await writeFile(path.join(weekDir, "_ai-generated.json"), JSON.stringify({
    schemaVersion: 1, targetWeek: week, status: "needs_review", reason: "observer-window-ended",
    manualPrompt: "manual fallback prompt", manualPath: aiPath
  }), "utf8");
  await updateWeeklySourceStatus({ weekRoot: weekDir, week, source: "daily", status: "ready", file: "daily.md", count: 1, summary: "目标周有日记" });

  await generateWeeklyProcessPack({ week, repoRoot: root, prepare: true });
  const before = await generateWeeklyProcessPack({ week, repoRoot: root });
  assert.ok(before.payload.excludedSources.ai);
  assert.match(await readFile(before.outputPath, "utf8"), /🔴 \*\*未验收\*\*.*AI 周回顾/s);

  const confirmed = await confirmManualAiReview({ repoRoot: root, week, confirm: true });
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.completionSource, "user-manual");
  assert.equal(confirmed.manualConfirmation.sha256, createHash("sha256").update(aiText, "utf8").digest("hex"));
  assert.equal(await readFile(aiPath, "utf8"), aiText);

  await generateWeeklyProcessPack({ week, repoRoot: root, prepare: true });
  const after = await generateWeeklyProcessPack({ week, repoRoot: root });
  assert.ok(after.payload.files.some((file) => file.path.endsWith("/ai.md")));
  assert.equal(after.payload.excludedSources.ai, undefined);
  const pack = await readFile(after.outputPath, "utf8");
  assert.match(pack, /✅ 成功（人工）.*AI 周回顾.*ai\.md/s);
  assert.match(pack, /纳入（人工文件）/);
  assert.ok(pack.includes("手动粘贴的 AI 正文，保留一个可识别的事实。"));
});

test("confirmed target week with ready required inputs and verified empty sources assembles from cached preprocessing", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "learn-x-weekly-fast-path-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const week = "2026-W40";
  const weekDir = path.join(root, "03_input/weekly", week);
  const outputDir = path.join(root, "04_output/_dist/weekly", week);
  await mkdir(weekDir, { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ type: "module", scripts: {} }), "utf8");

  await writeFile(path.join(weekDir, "daily.md"), "2026-09-28\n日记记录了本周的真实事项和判断。", "utf8");
  const manualAiReview = [
    `# AI 周回顾｜${week}`,
    `目标回顾周期：${week}`,
    "## 具体的人和事",
    "本周发生了值得回顾的具体事情。",
    "## 本周议题",
    "本周形成了一个有证据的判断。",
    "## 精华议题摘要",
    "保留核心问题与答案。",
    "## 核心洞察与判断变化",
    "写清楚判断如何变化。"
  ].join("\n\n");
  await writeFile(path.join(weekDir, "ai.md"), manualAiReview, "utf8");
  await writeFile(path.join(weekDir, "weekly.md"), [
    `# 周记输入｜${week}`,
    `目标周：${week}`,
    "目标覆盖范围：2026-09-28 至 2026-10-04",
    "写作日标题：10.5",
    "定位依据：目标周日期与覆盖范围匹配",
    "采集时间：2026-10-05T00:00:00.000Z",
    "来源：https://example.invalid/weekly",
    "## 本周记录",
    "这是一段已确认的周记正文，包含足够具体的事实和思考。"
  ].join("\n\n"), "utf8");
  await writeFile(path.join(weekDir, "voice.md"), [
    `# Voice-X 核心重点｜${week}`,
    "- 来源：Voice-X",
    "- 采集范围：2026-09-28 00:00:00 至 2026-10-05 00:00:00（不含结束时刻）",
    "- 完整扫描：是",
    "- 下界已覆盖：是",
    "- 记录数：1",
    "- 分页：已完成（1 页）",
    "",
    "## 中文录音标题",
    "- 录制时间：2026-09-29T10:00:00+08:00",
    "- 处理后原文字符数：4000",
    "- AI 洞察字符数：3000",
    "",
    "### 核心总结",
    "记录了清晰的核心判断、证据、边界和行动。".repeat(80),
    "### 芒格之魂洞察",
    "从多个思维模型交叉验证风险与长期结果。".repeat(60)
  ].join("\n"), "utf8");
  await writeFile(path.join(weekDir, "_ai-generated.json"), JSON.stringify({
    schemaVersion: 1, targetWeek: week, status: "confirmed", completionSource: "user-manual",
    manualConfirmation: { sha256: createHash("sha256").update(manualAiReview, "utf8").digest("hex") }
  }), "utf8");

  await updateWeeklySourceStatus({ weekRoot: weekDir, week, source: "daily", status: "ready", file: "daily.md", count: 1, summary: "目标周有日记", preservedStaleFile: false });
  await updateWeeklySourceStatus({ weekRoot: weekDir, week, source: "flomo", status: "empty", file: "flomo.md", count: 0, summary: "完整扫描 2026-09-28 00:00 至 2026-10-05 00:00 完成；下界已覆盖：是；0 条，确认无匹配（分页 1 页）", preservedStaleFile: false });
  await updateWeeklySourceStatus({ weekRoot: weekDir, week, source: "voice", status: "ready", file: "voice.md", count: 1, summary: "完整扫描 2026-09-28 00:00:00 至 2026-10-05 00:00:00 完成；下界已覆盖：是；1 条新版 AI 洞察（分页 1 页）", preservedStaleFile: false });

  const gatePayload = (await import("./collect-weekly-input.mjs")).collectWeeklyInput({ week, repoRoot: root, allowOversized: true });
  assert.deepEqual(await validateWeeklyProcessInputs({ week, repoRoot: root, payload: await gatePayload }), []);
  await generateWeeklyProcessPack({ week, repoRoot: root, prepare: true });
  const result = await generateWeeklyProcessPack({ week, repoRoot: root });
  assert.equal(result.processPayload.week, week);
  await writeFile(path.join(weekDir, "ai.md"), `${manualAiReview}\n后续未经确认的修改`, "utf8");
  const changedManualAiGate = await validateWeeklyProcessInputs({ week, repoRoot: root, payload: await gatePayload });
  assert.ok(changedManualAiGate.some((issue) => issue.includes("人工确认后的 ai.md 内容已变化")));
  await writeFile(path.join(weekDir, "ai.md"), manualAiReview, "utf8");
  assert.equal(result.processPayload.preprocessing.exclusions.length, 0);
  const pack = await readFile(result.outputPath, "utf8");
  assert.match(pack, /2026-W40/);
  assert.match(pack, /Voice-X/);
  assert.equal(result.metrics.sourceBodyChars, result.fileSummaries.reduce((sum, file) => sum + file.processChars, 0));
  assert.equal(result.metrics.previousOutputChars, 0);
  assert.equal(result.metrics.packChars, countInputChars(pack));
  assert.ok((await readFile(path.join(outputDir, "input.json"), "utf8")).includes("处理后原文字符数：4000"));

  const voicePath = path.join(weekDir, "voice.md");
  const validVoice = await readFile(voicePath, "utf8");
  await writeFile(voicePath, validVoice.replace("- 下界已覆盖：是", "- 下界已覆盖：否"));
  assert.ok((await validateWeeklyProcessInputs({ week, repoRoot: root, payload: await gatePayload })).some((issue) => issue.includes("Voice-X 文件缺少完整扫描或下界覆盖证据")));
  await writeFile(voicePath, validVoice);
  const statusMismatchPayload = await gatePayload;
  statusMismatchPayload.sourceStatuses.voice.count = 2;
  assert.ok((await validateWeeklyProcessInputs({ week, repoRoot: root, payload: statusMismatchPayload })).some((issue) => issue.includes("Voice-X 文件记录数与来源状态侧车不一致")));
  statusMismatchPayload.sourceStatuses.voice.count = 1;
  statusMismatchPayload.sourceStatuses.flomo.summary = "完整扫描 2026-09-21 00:00 至 2026-09-28 00:00 完成；下界已覆盖：是；0 条，确认无匹配（分页 1 页）";
  assert.ok((await validateWeeklyProcessInputs({ week, repoRoot: root, payload: statusMismatchPayload })).some((issue) => issue.includes("Flomo flomo.md 必须采集成功")));

  await writeFile(path.join(weekDir, "flomo.md"), [
    `# Flomo 周输入｜${week}`,
    "- 采集范围：2026-09-28 00:00 至 2026-10-05 00:00（不含结束时刻）",
    "- 完整扫描：是",
    "- 下界已覆盖：是",
    "- 扫描记录：1",
    "- 全库计数：观察到 1 / 1；未枚举 0 条",
    "- 分页：已完成（1 页）",
    "- 目标周记录：1",
    "",
    "## 2026-09-29 10:00",
    "- 来源：https://example.invalid/memo",
    "",
    "本周记录了一项有事实和判断的真实工作。"
  ].join("\n"));
  await updateWeeklySourceStatus({ weekRoot: weekDir, week, source: "flomo", status: "ready", file: "flomo.md", count: 1, summary: "完整扫描 2026-09-28 00:00 至 2026-10-05 00:00 完成；下界已覆盖：是；1 条；全库计数 1/1，未枚举 0 条（分页 1 页）", preservedStaleFile: false });
  const readyFlomoPayload = await (await import("./collect-weekly-input.mjs")).collectWeeklyInput({ week, repoRoot: root, allowOversized: true });
  assert.deepEqual(await validateWeeklyProcessInputs({ week, repoRoot: root, payload: readyFlomoPayload }), []);

  const minuteFlomo = await readFile(path.join(weekDir, "flomo.md"), "utf8");
  await writeFile(path.join(weekDir, "flomo.md"), minuteFlomo.replace("## 2026-09-29 10:00", "## 2026-09-29 10:00:31"));
  const secondsFlomoPayload = await (await import("./collect-weekly-input.mjs")).collectWeeklyInput({ week, repoRoot: root, allowOversized: true });
  assert.deepEqual(await validateWeeklyProcessInputs({ week, repoRoot: root, payload: secondsFlomoPayload }), []);
  await writeFile(path.join(weekDir, "flomo.md"), minuteFlomo);

  await writeFile(path.join(weekDir, "flomo.md"), (await readFile(path.join(weekDir, "flomo.md"), "utf8"))
    .replace("观察到 1 / 1；未枚举 0 条", "观察到 1 / 预期 2；未枚举 1 条（容差内，最多 10 条）"));
  await updateWeeklySourceStatus({ weekRoot: weekDir, week, source: "flomo", status: "ready", file: "flomo.md", count: 1,
    summary: "完整扫描 2026-09-28 00:00 至 2026-10-05 00:00 完成；下界已覆盖：是；1 条；全库计数 1/2，未枚举 1 条（容差内，最多 10 条）（分页 1 页）", preservedStaleFile: false });
  const acceptedGapPayload = await (await import("./collect-weekly-input.mjs")).collectWeeklyInput({ week, repoRoot: root, allowOversized: true });
  assert.deepEqual(await validateWeeklyProcessInputs({ week, repoRoot: root, payload: acceptedGapPayload }), []);

  acceptedGapPayload.sourceStatuses.flomo = { ...acceptedGapPayload.sourceStatuses.flomo, status: "empty", count: 0,
    summary: "完整扫描 2026-09-28 00:00 至 2026-10-05 00:00 完成；下界已覆盖：是；0 条（可见结果为 0，缺口可能影响本周覆盖）；全库计数 1/2，未枚举 1 条（容差内，最多 10 条）（分页 1 页）" };
  assert.deepEqual(await validateWeeklyProcessInputs({ week, repoRoot: root, payload: acceptedGapPayload }), []);

  const cleanFlomo = (await readFile(path.join(weekDir, "flomo.md"), "utf8"))
    .replace("观察到 1 / 预期 2；未枚举 1 条（容差内，最多 10 条）", "观察到 1 / 1；未枚举 0 条");
  await writeFile(path.join(weekDir, "flomo.md"), cleanFlomo);
  await updateWeeklySourceStatus({ weekRoot: weekDir, week, source: "flomo", status: "ready", file: "flomo.md", count: 2,
    summary: "完整扫描 2026-09-28 00:00 至 2026-10-05 00:00 完成；下界已覆盖：是；2 条；全库计数 1/1，未枚举 0 条（分页 1 页）", preservedStaleFile: false });
  const mismatchPayload = await (await import("./collect-weekly-input.mjs")).collectWeeklyInput({ week, repoRoot: root, allowOversized: true });
  assert.ok((await validateWeeklyProcessInputs({ week, repoRoot: root, payload: mismatchPayload })).some((issue) => issue.includes("Flomo 文件记录数与来源状态侧车不一致")));
  await updateWeeklySourceStatus({ weekRoot: weekDir, week, source: "flomo", status: "ready", file: "flomo.md", count: 1,
    summary: "完整扫描 2026-09-28 00:00 至 2026-10-05 00:00 完成；下界已覆盖：是；1 条；全库计数 1/1，未枚举 0 条（分页 1 页）", preservedStaleFile: false });

  const longJournalPath = path.join(weekDir, "weekly.md");
  const longJournal = `${await readFile(longJournalPath, "utf8")}\n\n${"这段确认过的周记原文需要完整保留，不经过压缩。".repeat(800)}\n\n超长周记原文末尾核验标记。`;
  await writeFile(longJournalPath, longJournal);
  const longJournalPayload = await (await import("./collect-weekly-input.mjs")).collectWeeklyInput({ week, repoRoot: root, allowOversized: true });
  assert.ok(longJournalPayload.files.find((file) => file.path.endsWith("/weekly.md")).rawChars > 15_000);
  assert.deepEqual(await validateWeeklyProcessInputs({ week, repoRoot: root, payload: longJournalPayload }), []);
  await generateWeeklyProcessPack({ week, repoRoot: root, prepare: true });
  await generateWeeklyProcessPack({ week, repoRoot: root });
  assert.match(await readFile(path.join(outputDir, "process-pack.md"), "utf8"), /超长周记原文末尾核验标记/);
});

test("deterministically compresses structured Voice-X records and reports the final ratio", () => {
  const source = [
    "# Voice-X 核心重点｜2026-W36", "", "## with 测试", "",
    "## 核心总结", "", "关键事实与行动反馈。".repeat(500), "",
    "## 芒格之魂洞察", "", "核心判断与风险边界。".repeat(300)
  ].join("\n");
  const input = { path: "03_input/weekly/2026-W36/voice.md", text: source };
  const result = compressWeeklyProcessItems([input]);
  assert.equal(input.text, source);
  assert.notEqual(result.items[0].text, source);
  assert.ok(result.compression.outputChars < result.compression.sourceChars);
  assert.ok(result.compression.retainedRatio <= 0.25);
  assert.equal(result.compression.targetRetainedRatio, 0.125);
  assert.deepEqual(result.compression.targetRetainedRatioRange, [0.10, 0.15]);
});

test("renders the full source-to-final character chain with failures and compression", () => {
  const payload = {
    week: "2026-W36",
    selection: { path: "03_input/weekly/2026-W36" },
    sourceStatuses: {
      daily: { status: "ready", file: "daily.md", count: 2, summary: "有日记" },
      flomo: { status: "failed", file: "flomo.md", count: 0, summary: "采集失败：页面不可用", preservedStaleFile: true },
      ai: { status: "needs_review", file: "ai.md", count: 0, summary: "回复已生成但快照未验收", preservedStaleFile: false },
      voice: { status: "ready", file: "voice.md", count: 1, summary: "有洞察" },
      coach: { status: "empty", file: "coach.md", count: 0, summary: "本周 0 条记录，文件未生成", preservedStaleFile: false },
      "build-bot": { status: "unavailable", file: "build-bot.md", count: 0, summary: "机器人侧未完成", preservedStaleFile: false }
    },
    excludedFiles: [{ file: "flomo.md", present: true }]
  };
  const files = [
    { path: "03_input/weekly/2026-W36/daily.md", source: "daily", itemCount: 2, rawChars: 100, effectiveChars: 90, processChars: 90 },
    { path: "03_input/weekly/2026-W36/voice.md", source: "voice", itemCount: 1, rawChars: 1000, effectiveChars: 1000, processChars: 220 }
  ];
  const compression = { files: [{ path: files[1].path, sourceChars: 1000, candidateChars: 220, retainedRatio: 0.22 }] };
  const rows = buildInputAuditRows(payload, files, compression);
  const table = renderInputAuditTable(payload, files, compression);

  assert.equal(rows[0].file, "daily.md");
  assert.equal(rows.find((row) => row.file === "flomo.md").status, "failed");
  assert.match(table, /\| 优先级 \| 状态 \| 类型 \/ 产物 \| 来源 \| 文件 \|/);
  assert.match(table, /字符链路（文件原始 → 清洗有效〔去重前〕→ 最终纳入）/);
  const tableRows = table.split("### 重要来源\n")[1].split("### 可选来源\n")[0].split("\n").filter((line) => /^\|/.test(line)).slice(2);
  assert.match(tableRows[0], /\| P0 \| ✅ 成功 \| 日志 \| 飞书日记 \| \[daily\.md\]/);
  assert.match(tableRows[1], /\| P0 \| 🔴 \*\*失败\*\* \| 输入 \| Flomo \| \[flomo\.md\]/);
  assert.match(tableRows[2], /\| P0 \| 🔴 \*\*未验收\*\* \| 补充 \| AI 周回顾 \| ai\.md/);
  assert.match(table, /\*\*阶段前提：\*\* 飞书周记.*weekly\.md/);
  assert.doesNotMatch(table, /Action Feedback/);
  assert.doesNotMatch(table, /独立产物/);
  assert.match(table, /采集失败：页面不可用/);
  assert.match(table, /1000 → 1000 → 220（Voice-X 压缩，候选保留 22%）/);
  assert.doesNotMatch(table, /仅确定性清洗|未做语义压缩/);
  assert.match(table, /🟠 不可用 \| 复盘 \| 飞书机器人 Build \| build-bot\.md/);
  assert.match(table, /旧文件保留但过期、不计入/);
  assert.match(table, /未发现 \| 输入 \| 智慧之门 \| wisdom\.md/);
  assert.match(table, /本轮需关注：.*Flomo（flomo\.md：🔴 \*\*失败\*\*）/);
  assert.match(table, /本轮状态：\*\* 🔴 存在失败：Flomo/);
  assert.doesNotMatch(table, /本轮需关注：.*微信聊天/);
  assert.match(table, /未发现 \| 输入 \| 微信聊天 \| wechat\.md/);
  assert.match(table, /\]\(learnx:\/\/03_input%2Fweekly%2F2026-W36%2Fdaily\.md\)/);
});

test("audit table has no Action Feedback row after retirement and keeps input totals", () => {
  const payload = {
    week: "2026-W38",
    selection: { path: "03_input/weekly/2026-W38" },
    sourceStatuses: {},
    excludedFiles: []
  };
  const table = renderInputAuditTable(payload, [], { files: [] });

  assert.doesNotMatch(table, /Action Feedback/);
  assert.doesNotMatch(table, /独立产物/);
  assert.doesNotMatch(table, /action-feedback\.md/);
  assert.equal(buildInputAuditRows(payload, [], []).length, 14);
});

test("retired Jingdu stays out of weekly input rows even when stale status and file summaries are present", () => {
  const payload = {
    week: "2026-W39",
    range: { start: "2026-09-21T00:00:00Z", end: "2026-09-28T00:00:00Z" },
    selection: { path: "03_input/weekly/2026-W39" },
    generatedAt: "2026-09-28T00:00:00Z",
    stats: { fileCount: 2, itemCount: 2, uniqueItemCount: 2, duplicateCount: 0, excludedFileCount: 0 },
    sourceStatuses: {
      weread: { status: "ready", file: "weread.md", count: 3, summary: "本周划线" },
      jingdu: { status: "ready", file: "jingdu.md", count: 2, summary: "本周精读加工" }
    },
    excludedFiles: [],
    files: [],
    items: []
  };
  const files = [
    { path: "03_input/weekly/2026-W39/weread.md", source: "weread", itemCount: 3, rawChars: 300, effectiveChars: 300, processChars: 300 }
  ];
  const rows = buildInputAuditRows(payload, files, { files: [] });
  assert.ok(rows.some((row) => row.file === "weread.md"));
  assert.equal(rows.some((row) => row.file === "jingdu.md"), false);
  const table = renderInputAuditTable(payload, files, { files: [] });
  assert.doesNotMatch(table, /jingdu\.md|本周精读加工/);
  const pack = renderProcessPack(payload, [], files, [], { sourceCount: 0, files: [] });
  assert.doesNotMatch(pack, /jingdu\.md|本周精读加工/);
});

test("Stage 2 delivers an execution-scope preview without exposing not-yet-generated Memory", async () => {
  const skill = await readFile(new URL("../../learn-x-weekly-automation/SKILL.md", import.meta.url), "utf8");
  const stage2 = skill.slice(skill.indexOf("## 阶段 2"), skill.indexOf("## 阶段 3"));
  assert.match(stage2, /执行授权范围预览/);
  assert.match(stage2, /不展示尚未生成的记忆内容/);
  assert.match(stage2, /不构成授权/);
  assert.match(stage2, /最终确认卡/);
  assert.match(stage2, /Chat Pack 定稿内容保存并读回有效后，当前流程自动生成/);
  assert.match(stage2, /无需额外完成\/继续消息/);
  assert.doesNotMatch(stage2, /用一条消息说明已完成/);
  assert.doesNotMatch(stage2, /Action Feedback/);
  assert.doesNotMatch(stage2, /拟迁移条目：[^\n]+/);
});

test("Stage 1 automation requires a final character count for each included ready file", async () => {
  const skill = await readFile(new URL("../../learn-x-weekly-automation/SKILL.md", import.meta.url), "utf8");
  const stage1Report = skill.slice(skill.indexOf("阶段 1 汇报先给出"), skill.indexOf("## 阶段 1 内"));

  assert.match(stage1Report, /Action Feedback 已退役，输入表中不再有独立产物行/);
  assert.match(stage1Report, /「重要来源」和「可选来源」两张表/);
  assert.match(stage1Report, /`ai\.md` 是可选补充/);
  assert.doesNotMatch(stage1Report, /action:feedback/);
  assert.doesNotMatch(stage1Report, /在输入表后另列该草稿路径/);
  assert.match(stage1Report, /`countInputChars`（Unicode 码点数）/);
  assert.match(stage1Report, /链路写 `— → N`，不得把整格写成 `—`/);
  assert.match(skill, /日记状态 `ready`、至少一条有效记录且目标周匹配时，立即调用 `learn-x-weekly-journal`/);
  assert.match(skill, /日记就绪后可在执行器仍运行时写草稿/);
});

test("weekly automation no longer creates Action Feedback at Stage 1 (retired)", async () => {
  const skill = await readFile(new URL("../../learn-x-weekly-automation/SKILL.md", import.meta.url), "utf8");
  const stage1Report = skill.slice(skill.indexOf("阶段 1 汇报必须"), skill.indexOf("## 阶段 2："));
  const stage2 = skill.slice(skill.indexOf("## 阶段 2："), skill.indexOf("## 阶段 3："));

  assert.match(skill, /Action Feedback 已于 2026-10 退役/);
  assert.match(skill, /`周记已确认` 只确认周记草稿/);
  assert.doesNotMatch(stage1Report, /action:feedback -- draft/);
  assert.doesNotMatch(stage1Report, /两份草稿都已审核通过/);
  assert.doesNotMatch(stage2, /Action Feedback/);
  assert.doesNotMatch(stage2, /第 8 节/);
  assert.match(stage2, /回读 Process Pack 第 9 节/);
  assert.match(stage2, /上一 ISO 周.*完整的 `04_output\/weekly\/YYYY-WW\.md`/);
  assert.match(stage2, /阶段 2 汇报只报告上一周 Output 的周期、状态和绝对可点击文件链接，不复述旧 Output 正文或旧问答/);
  assert.match(stage2, /AI 回顾缺失不阻塞阶段 1 草稿，也不阻断阶段 2 Process Pack/);
  assert.match(stage2, /按来源配置顺序，已确认周记作为阶段前提单列/);
  assert.match(stage2, /「重要来源」和「可选来源」两张表/);
});

test("Stage 3 prepares candidates before one confirmation and has no image action", async () => {
  const skill = await readFile(new URL("../../learn-x-weekly-automation/SKILL.md", import.meta.url), "utf8");
  const stage2 = skill.slice(skill.indexOf("## 阶段 2："), skill.indexOf("## 阶段 3："));
  const stage3 = skill.slice(skill.indexOf("## 阶段 3："), skill.indexOf("## 边界"));
  const candidateIndex = stage3.indexOf("npm run memory:weekly -- --week YYYY-Www");
  const confirmationIndex = stage3.indexOf("最后确认卡");
  const finalizedContentIndex = stage3.indexOf("当前流程收到 Chat Pack 定稿内容后，立即读回");
  const failClosedIndex = stage3.indexOf("任一检查失败都报告具体缺项并停在阶段 2，不生成确认卡");
  const fingerprintVerifyIndex = stage3.indexOf("npm run memory:weekly -- --week YYYY-Www --verify-approval");
  const memoryIndex = stage3.indexOf("将获准条目写入正确的季度 Memory 目标");
  const backupIndex = stage3.indexOf("npm run backup:weekly -- --period <period-id>");
  const ywcontextIndex = stage3.indexOf("Memory 写入并完成本地权威目标读回后，自动派生 YWContext P1 完整内容同步");

  assert.doesNotMatch(stage2, /weekly-core\.png|image:weekly|图片提示词/);
  assert.ok(finalizedContentIndex >= 0 && finalizedContentIndex < candidateIndex);
  assert.ok(failClosedIndex >= finalizedContentIndex && failClosedIndex < candidateIndex);
  assert.ok(candidateIndex >= 0 && candidateIndex < confirmationIndex);
  assert.ok(confirmationIndex >= 0 && confirmationIndex < memoryIndex);
  assert.ok(fingerprintVerifyIndex >= 0 && fingerprintVerifyIndex < memoryIndex);
  assert.ok(stage3.includes("--fingerprint <confirmed.batch.sourceBindings.learnxMemoryFingerprint>"));
  assert.match(stage3, /card\.fingerprint` 只用于官方 Codex 宿主确认/);
  assert.match(stage3, /Codex 宿主必须将 `unified\.display` 原样作为一条独立助手消息展示/);
  assert.match(stage3, /用户在同一线程只需回复「确认」「确认执行」或「确认继续」/);
  assert.match(stage3, /同线程消息 ID、顺序和回复哈希/);
  assert.ok(memoryIndex >= 0 && memoryIndex < backupIndex);
  assert.ok(backupIndex >= 0 && backupIndex < ywcontextIndex);
  assert.doesNotMatch(stage3, /ywnext|YW Next/);
  assert.match(stage3, /Flomo 只依赖本次确认的备份成功/);
  assert.match(stage3, /dynamic_ywcontext_sync_unavailable/);
  assert.doesNotMatch(stage3, /weekly-core\.png|image:weekly|图片提示词|generate-weekly-image/);
  assert.match(stage3, /Overall: partial/);
  assert.match(skill, /缺少 Bridge 原 run 标识时，只保留 `needs_review`，不猜测原任务归属、不观察不明会话、不重发/);
  assert.match(stage3, /验证文件目标周与本轮一致.*空壳\/模板.*必需章节完整且实质正文有效.*无占位文本/);
  assert.match(stage3, /任一检查失败都报告具体缺项并停在阶段 2，不生成确认卡/);
  assert.match(stage3, /长期候选为 0 个仍展示完整确认卡/);
  assert.match(stage3, /旧指纹立即失效/);
  assert.match(stage3, /无需用户另发 `Chat Pack 已完成`、`继续` 或 `给我完整确认卡`/);
  assert.doesNotMatch(stage3, /说明 Chat Pack 已完成的单条消息/);
  assert.doesNotMatch(skill, /ljg-card/);
  assert.doesNotMatch(skill, /~\/Downloads\/Learn-X-周报/);
  assert.doesNotMatch(stage2, /图片路径|weekly-core\.png|image:weekly/);
  assert.match(stage2, /备份载荷（`01_core\/`、`03_input\/`、`04_output\/`、`05_library\/`(?:，不含图像文件)?）/);
});

test("weekly automation restricts reverse-sync to audited weekly memory", async () => {
  const skill = await readFile(new URL("../../learn-x-weekly-automation/SKILL.md", import.meta.url), "utf8");
  const stage2 = skill.slice(skill.indexOf("## 阶段 2："), skill.indexOf("## 阶段 3："));
  const stage3 = skill.slice(skill.indexOf("## 阶段 3："), skill.indexOf("## 边界"));

  assert.doesNotMatch(stage2, /npm run sync:flomo|Flomo 同步对象|Flomo 载荷/);
  assert.match(stage3, /npm run sync:flomo -- --period <period-id> --only weekly-memory/);
  assert.match(stage3, /不得同步 Weekly Output 正文、周记、季度 Memory、芒格洞察、问题回答或其他栏目/);
  assert.match(stage3, /仅限 `Flomo｜长期硬盘记忆` 的周度同步状态/);
});

test("complete Weekly Output prompt defines facts, memory candidates, comparison and machine contracts", async () => {
  const prompt = await readFile(new URL("../../../../02_prompts/chatpack/reflective-decision/weekly-output.md", import.meta.url), "utf8");
  assert.match(prompt, /^# Learn-X Weekly Output 生成规范/m);
  assert.match(prompt, /Weekly Output 是 Learn-X 的\*\*周度记忆层\*\*/);
  assert.match(prompt, /本周事实以：[\s\S]*`04_output\/_dist\/weekly\/YYYY-Www\/process-pack\.md`[\s\S]*为准/);
  assert.match(prompt, /## 9\. 值得长期保留/);
  assert.match(prompt, /本节最多 300 字/);
  assert.match(prompt, /恰好提出 3 个值得用户本人回答的问题/);
  assert.match(prompt, /## 11\. 本周最值得思考的 3 个问题与回答/);
  assert.match(prompt, /## 12\. 全文核心重点纪要/);
  assert.match(prompt, /## 13\. 芒格之魂的洞察/);
  assert.doesNotMatch(prompt, /请查看.*weekly-output-rules/);
});

function renderWeeklyPackWithComparison(previousOutput) {
  return renderProcessPack({
    week: "2026-W01",
    range: { start: "2025-12-29T00:00:00.000Z", end: "2026-01-04T23:59:59.999Z" },
    selection: { path: "03_input/weekly/2026-W01", mode: "iso" },
    generatedAt: "2026-01-05T00:00:00.000Z",
    stats: { fileCount: 0, itemCount: 0, uniqueItemCount: 0, duplicateCount: 0, excludedFileCount: 0 },
    sourceStatuses: {},
    files: [],
    excludedFiles: []
  }, [], [], [], { sourceCount: 0, files: [] }, previousOutput);
}
