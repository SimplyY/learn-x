import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mergeEditableConfig, prepareChatPackEdits, writePreparedEdits } from "./chatpack-editor.mjs";
import {
  buildChatPackPromptPayload,
  buildChatPackTooltip,
  buildContentPayload,
  buildGraphPayload,
  extractPromptTooltipSource,
  isPublicPrivatePath,
  PUBLIC_CHATPACK_PROMPT_IDS,
  readPublicChatPackPromptSnapshots,
  renderMarkdown
} from "./static-graph.mjs";
import { readPromptAssets } from "./prompt-assets.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const fixtureRoot = path.join(repoRoot, "app/code/.test-tmp/chatpack-editor");

test("public graph excludes private workflow material and local graph retains capabilities", async () => {
  assert.equal(isPublicPrivatePath("01_core/memory-archive/2026-Q2.memory.md"), true);
  assert.equal(isPublicPrivatePath("02_prompts/chatpack/insight/munger-soul.md"), true);
  assert.equal(isPublicPrivatePath(".agents/skills/learn-x-periodic-insight/SKILL.md"), true);
  assert.equal(isPublicPrivatePath(".agents/skills/learn-x-weekly-automation/SKILL.md"), true);
  assert.equal(isPublicPrivatePath("docs/PERIODIC_INSIGHTS.md"), true);
  // WeRead 存量划线归档（ADR 0002）：私有阅读数据，公开构建必须排除——前缀误删时此断言必须红
  assert.equal(isPublicPrivatePath("05_library/weread/fiction/2025.md"), true);
  assert.equal(isPublicPrivatePath("05_library/weread/_index.md"), true);
  assert.equal(isPublicPrivatePath("05_library/weread/_manifest.json"), true);
  const [publicGraph, publicContent, localGraph] = await Promise.all([
    buildGraphPayload({ includeContent: false, target: "public" }),
    buildContentPayload({ target: "public" }),
    buildGraphPayload({ includeContent: false, target: "local" })
  ]);

  assert.equal(publicGraph.runtime.canEditChatPack, false);
  const publicGraphJson = JSON.stringify(publicGraph);
  assert.doesNotMatch(publicGraphJson, /Core\/道|Core\/法|BZKNwMA5KiczTFkiFAEcqUeDnXg|RfwBwmu6piXlM5kP0HRcFXMmn4b/);
  assert.doesNotMatch(JSON.stringify(publicContent), /Core\/道|Core\/法|BZKNwMA5KiczTFkiFAEcqUeDnXg|RfwBwmu6piXlM5kP0HRcFXMmn4b/);
  assert.equal(localGraph.runtime.canEditChatPack, true);
  const coreSources = localGraph.customContextFiles.filter((file) => file.path.startsWith("Core/"));
  assert.deepEqual(coreSources.map((file) => file.path).sort(), ["Core/法", "Core/道"]);
  assert.equal(coreSources.find((file) => file.path === "Core/道").baseWeight, 85);
  assert.equal(coreSources.find((file) => file.path === "Core/道").defaultStrategy, "high");
  const wereadIndex = localGraph.contextFiles.find((file) => file.path === "05_library/weread/_index.md");
  assert.ok(wereadIndex, "local context tree must surface the WeRead archive index");
  const outputSubtypes = localGraph.chatPackConfig.dialogueTypes
    .flatMap((type) => type.subtypes)
    .filter((subtype) => /reflective-decision\.(?:weekly|monthly|yearly)-output$/.test(subtype.id));
  assert.equal(outputSubtypes.length, 3);
  assert.equal(outputSubtypes.some((subtype) =>
    subtype.recommendedSources.some((source) => /(?:weekly|monthly|yearly)-output-rules\.md$/.test(source))
  ), false, "period rules are carried by the complete main prompt, not duplicate context files");
  assert.equal(publicGraph.customContextFiles.some((file) => isPublicPrivatePath(file.path)), false);
  assert.equal(
    publicGraph.customContextFiles.some((file) => /reflective-decision\/(weekly|monthly|yearly)-output\.md$/.test(file.path)),
    false
  );
  assert.equal(localGraph.customContextFiles.some((file) => file.path.startsWith("03_input/")), true);

  const publicSubtypeIds = publicGraph.chatPackConfig.dialogueTypes.flatMap((type) =>
    type.subtypes.map((subtype) => subtype.id)
  );
  assert.equal(publicSubtypeIds.some((id) => id.endsWith("-output")), false);
  const publicPaths = [
    ...publicGraph.files.map((file) => file.path),
    ...publicGraph.customContextFiles.map((file) => file.path),
    ...publicGraph.contextFiles.map((file) => file.path)
  ];
  assert.equal(publicPaths.some((filePath) => isPublicPrivatePath(filePath)), false);
  assert.equal(publicPaths.some((filePath) => filePath.startsWith("02_prompts/chatpack/insight/")), false);
});

test("Chat Pack payload keeps local period prompts out of public builds", async () => {
  const [publicPayload, localPayload] = await Promise.all([
    buildChatPackPromptPayload({ target: "public" }),
    buildChatPackPromptPayload({ target: "local" })
  ]);

  assert.equal(localPayload.subtypes["reflective-decision.weekly-output"], "");
  assert.equal(localPayload.assets["reflective-decision.weekly-output"].prompt_id, "chatpack.weekly-output");
  assert.equal(localPayload.assets["reflective-decision.weekly-output"].runtime, "feishu-latest");
  assert.equal("revision" in localPayload.assets["reflective-decision.weekly-output"], false);
  assert.equal(Object.keys(localPayload.subtypes).some((id) => id.includes("wechat")), false);
  assert.equal(Boolean(publicPayload.subtypes["reflective-decision.weekly-output"]), false);
  assert.equal(Object.keys(publicPayload.subtypes).length > 0, true);
  assert.equal(Object.keys(publicPayload.enhancers).length > 0, true);
});

test("public static payload excludes governed prompt paths and bodies while keeping entries visibly unavailable", async () => {
  const manifest = await readPromptAssets(repoRoot, { optional: false });
  const [graph, content, prompts] = await Promise.all([
    buildGraphPayload({ includeContent: false, target: "public" }),
    buildContentPayload({ target: "public" }),
    buildChatPackPromptPayload({ target: "public" })
  ]);
  const serialized = JSON.stringify({ graph, content, prompts });
  for (const [promptId, asset] of Object.entries(manifest.assets)) {
    assert.equal(content.files[asset.local_path], undefined, `${promptId} source path is omitted from public content`);
    assert.equal(graph.files.some((file) => file.path === asset.local_path), false, `${promptId} source path is omitted from public graph`);
    assert.equal(
      graph.chatPackConfig.enhancers.some((enhancer) => enhancer.promptPath === asset.local_path),
      false,
      `${promptId} local prompt path is omitted from the public Chat Pack config`
    );
    const body = (await readFile(path.join(repoRoot, asset.local_path), "utf8")).trim();
    assert.equal(body ? serialized.includes(body) : false, false, `${promptId} body is absent from every public payload`);
  }

  const publicSubtype = graph.chatPackConfig.dialogueTypes
    .flatMap((type) => type.subtypes)
    .find((subtype) => subtype.id === "learning-insight.first-principles");
  assert.equal(publicSubtype.managedPrompt.unavailable, true);
  assert.match(publicSubtype.managedPrompt.unavailable_reason, /公开静态版/);
  assert.equal(prompts.subtypes["learning-insight.first-principles"], "");
  assert.equal(prompts.assets["learning-insight.first-principles"].unavailable, true);
  for (const id of ["munger-soul", "one-step-deeper"]) {
    const enhancer = graph.chatPackConfig.enhancers.find((item) => item.id === id);
    assert.equal(enhancer.managedPrompt.unavailable, true, `${id} remains local-only in the public build`);
    assert.equal(prompts.enhancers[id], "", `${id} body is not packaged in the public prompt payload`);
    assert.equal(prompts.assets[id].unavailable, true, `${id} is marked unavailable in the public payload`);
  }
  assert.ok(prompts.subtypes["learning-insight.ljg-learn"].length > 0, "non-governed Chat Pack prompts remain available");
});

test("approved public Prompt snapshots are hash-checked and limited to the allowlist", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "learn-x-public-prompts-"));
  const snapshotPath = path.join(directory, "public-chatpack-prompts.json");
  const assets = Object.fromEntries(PUBLIC_CHATPACK_PROMPT_IDS.map((promptId, index) => {
    const content = `Public test Prompt ${index + 1}\n`;
    return [promptId, {
      prompt_id: promptId,
      prompt_revision: index + 1,
      prompt_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
      prompt_fetched_at: "2026-11-25T00:00:00.000Z",
      content
    }];
  }));
  const snapshotFile = { schema_version: "learn-x-public-chatpack-prompts/v1", assets };

  try {
    await writeFile(snapshotPath, JSON.stringify(snapshotFile), "utf8");
    const snapshots = await readPublicChatPackPromptSnapshots(snapshotPath);
    assert.deepEqual(Object.keys(snapshots).sort(), [...PUBLIC_CHATPACK_PROMPT_IDS].sort());

    const [graph, prompts] = await Promise.all([
      buildGraphPayload({ includeContent: false, target: "public", publicChatPackSnapshots: snapshots }),
      buildChatPackPromptPayload({ target: "public", publicChatPackSnapshots: snapshots })
    ]);
    for (const promptId of PUBLIC_CHATPACK_PROMPT_IDS) {
      const id = promptId.slice("chatpack.".length);
      const subtype = graph.chatPackConfig.dialogueTypes.flatMap((type) => type.subtypes).find((item) => item.id === `learning-insight.${id}`);
      const item = subtype || graph.chatPackConfig.enhancers.find((enhancer) => enhancer.id === id);
      assert.ok(item, `${promptId} remains selectable`);
      assert.equal(item.managedPrompt, undefined, `${promptId} uses its approved static snapshot`);
      assert.equal(subtype ? prompts.subtypes[subtype.id] : prompts.enhancers[id], snapshots[promptId].content);
      assert.equal(prompts.assets[item.id], undefined);
    }

    const unapproved = JSON.parse(JSON.stringify(snapshotFile));
    unapproved.assets["chatpack.learning-insight.first-principles"] = assets[PUBLIC_CHATPACK_PROMPT_IDS[0]];
    await writeFile(snapshotPath, JSON.stringify(unapproved), "utf8");
    await assert.rejects(readPublicChatPackPromptSnapshots(snapshotPath), /approved allowlist/);

    const tampered = JSON.parse(JSON.stringify(snapshotFile));
    tampered.assets[PUBLIC_CHATPACK_PROMPT_IDS[0]].content += "tampered";
    await writeFile(snapshotPath, JSON.stringify(tampered), "utf8");
    await assert.rejects(readPublicChatPackPromptSnapshots(snapshotPath), /hash mismatch/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("chat pack tooltips prefer prompt purpose and clean markdown noise", () => {
  const purpose = extractPromptTooltipSource(`# ljg-book - AI Chat Prompt

> Source: .agents/skills/ljg-book/SKILL.md
> Purpose: **以问题为轴拆书**

## 使用方式

把本文件整体复制到 AI Chat。
`);
  assert.equal(purpose, "**以问题为轴拆书**");
  assert.equal(buildChatPackTooltip("拆解一本书", purpose), "拆解一本书 以问题为轴拆书");

  const description = extractPromptTooltipSource(`---
name: sample
description: "Use this skill to deconstruct a book into its core question."
---

# sample

First paragraph.
`);
  assert.equal(description, "Use this skill to deconstruct a book into its core question.");

  const fallback = extractPromptTooltipSource(`# sample

## Heading

第一段正文，带 **加粗**、[链接](https://example.com) 和 \`code\`。
`);
  assert.equal(fallback, "第一段正文，带 加粗 、链接 和 code 。");

  assert.equal(buildChatPackTooltip("x".repeat(260)).length, 200);
});

test("renders Learn-X file links as resolvable internal targets", () => {
  const html = renderMarkdown("[daily.md](learnx://03_input%2Fweekly%2F2026-W36%2Fdaily.md)");
  assert.match(html, /href="#"/);
  assert.match(html, /class="wiki-link"/);
  assert.match(html, /data-target="03_input\/weekly\/2026-W36\/daily\.md"/);
  assert.doesNotMatch(renderMarkdown("daily.md"), /href=/);
});

test("editor preserves immutable fields while updating order and editable content", () => {
  const source = fixtureConfig();
  const payload = {
    dialogueTypes: [
      { ...source.dialogueTypes[1], name: "第二类改名" },
      {
        ...source.dialogueTypes[0],
        subtypes: [
          {
            ...source.dialogueTypes[0].subtypes[0],
            name: "子类型改名",
            currentQuestion: "默认当前问题",
            recommendedSources: ["README.md"]
          }
        ]
      }
    ],
    enhancers: [{ ...source.enhancers[0], name: "增强器改名", group: "tampered" }]
  };
  const merged = mergeEditableConfig(source, payload, fixtureRoot);
  assert.deepEqual(merged.dialogueTypes.map((type) => type.id), ["beta", "alpha"]);
  assert.equal(merged.dialogueTypes[1].subtypes[0].name, "子类型改名");
  assert.equal(merged.dialogueTypes[1].subtypes[0].currentQuestion, "默认当前问题");
  assert.deepEqual(merged.dialogueTypes[1].subtypes[0].recommendedSources, ["README.md"]);
  assert.equal(merged.enhancers[0].name, "增强器改名");
  assert.equal(merged.enhancers[0].group, "length");
});

test("editor writes a validated prompt and rejects repository traversal", async (context) => {
  await rm(fixtureRoot, { recursive: true, force: true });
  context.after(() => rm(fixtureRoot, { recursive: true, force: true }));
  await mkdir(path.join(fixtureRoot, "00_config"), { recursive: true });
  await mkdir(path.join(fixtureRoot, "02_prompts/chatpack/alpha"), { recursive: true });
  await writeFile(path.join(fixtureRoot, "00_config/chatpack.config.json"), `${JSON.stringify(fixtureConfig(), null, 2)}\n`);
  await writeFile(path.join(fixtureRoot, "README.md"), "# Fixture\n");
  await writeFile(path.join(fixtureRoot, "02_prompts/chatpack/alpha/one.md"), "old\n");

  const source = fixtureConfig();
  const payload = {
    dialogueTypes: source.dialogueTypes,
    enhancers: source.enhancers,
    prompt: { kind: "subtype", id: "alpha.one", content: "# Updated prompt" }
  };
  const writes = await prepareChatPackEdits({ repoRoot: fixtureRoot, payload });
  await writePreparedEdits(writes);
  assert.equal(await readFile(path.join(fixtureRoot, "02_prompts/chatpack/alpha/one.md"), "utf8"), "# Updated prompt\n");

  const unsafePayload = structuredClone(payload);
  unsafePayload.dialogueTypes[0].subtypes[0].recommendedSources = ["../outside.md"];
  await assert.rejects(() => prepareChatPackEdits({ repoRoot: fixtureRoot, payload: unsafePayload }), /Unsafe recommended/);
  const retiredTruthPayload = structuredClone(payload);
  retiredTruthPayload.dialogueTypes[0].subtypes[0].recommendedSources = ["01_core/道/01_自我认知.md"];
  await assert.rejects(() => prepareChatPackEdits({ repoRoot: fixtureRoot, payload: retiredTruthPayload }), /historical Dao\/Fa/);
  const coreSourcesPayload = structuredClone(payload);
  coreSourcesPayload.dialogueTypes[0].subtypes[0].recommendedSources = ["Core/道", "Core/法"];
  const coreSources = mergeEditableConfig(source, coreSourcesPayload, fixtureRoot);
  assert.deepEqual(coreSources.dialogueTypes[0].subtypes[0].recommendedSources, ["Core/道", "Core/法"]);
});

test("editor adds categories and moves subtype prompts without deleting existing items", async (context) => {
  await rm(fixtureRoot, { recursive: true, force: true });
  context.after(() => rm(fixtureRoot, { recursive: true, force: true }));
  await mkdir(path.join(fixtureRoot, "00_config"), { recursive: true });
  await mkdir(path.join(fixtureRoot, "02_prompts/chatpack/alpha"), { recursive: true });
  await writeFile(path.join(fixtureRoot, "00_config/chatpack.config.json"), `${JSON.stringify(fixtureConfig(), null, 2)}\n`);
  await writeFile(path.join(fixtureRoot, "02_prompts/chatpack/alpha/one.md"), "# Original prompt\n");

  const source = fixtureConfig();
  const payload = {
    dialogueTypes: [
      { ...source.dialogueTypes[0], subtypes: [] },
      source.dialogueTypes[1],
      {
        id: "frequent",
        name: "高频",
        useCases: "常用提示词",
        behaviorDirections: [],
        outputGoal: "",
        avoid: [],
        subtypes: [{ ...source.dialogueTypes[0].subtypes[0], previousId: "alpha.one", id: "frequent.one" }]
      }
    ],
    enhancers: source.enhancers
  };

  const writes = await prepareChatPackEdits({ repoRoot: fixtureRoot, payload });
  await writePreparedEdits(writes);
  const config = JSON.parse(await readFile(path.join(fixtureRoot, "00_config/chatpack.config.json"), "utf8"));
  assert.deepEqual(config.dialogueTypes.map((type) => type.id), ["alpha", "beta", "frequent"]);
  assert.deepEqual(config.dialogueTypes[2].subtypes.map((subtype) => subtype.id), ["frequent.one"]);
  assert.equal(await readFile(path.join(fixtureRoot, "02_prompts/chatpack/frequent/one.md"), "utf8"), "# Original prompt\n");

  const missingExisting = structuredClone(payload);
  missingExisting.dialogueTypes = missingExisting.dialogueTypes.filter((type) => type.id !== "beta");
  await assert.rejects(() => prepareChatPackEdits({ repoRoot: fixtureRoot, payload: missingExisting }), /Invalid dialogue type list|Missing existing dialogue type/);

  await writeFile(path.join(fixtureRoot, "00_config/chatpack.config.json"), `${JSON.stringify(source, null, 2)}\n`);
  const invalidId = structuredClone(payload);
  invalidId.dialogueTypes[2].id = "../bad";
  invalidId.dialogueTypes[2].subtypes[0].id = "../bad.one";
  await assert.rejects(() => prepareChatPackEdits({ repoRoot: fixtureRoot, payload: invalidId }), /Dialogue type id/);
});

test("editor deletes categories only when explicitly allowed and keeps prompt files", async (context) => {
  await rm(fixtureRoot, { recursive: true, force: true });
  context.after(() => rm(fixtureRoot, { recursive: true, force: true }));
  await mkdir(path.join(fixtureRoot, "00_config"), { recursive: true });
  await mkdir(path.join(fixtureRoot, "02_prompts/chatpack/alpha"), { recursive: true });
  await writeFile(path.join(fixtureRoot, "00_config/chatpack.config.json"), `${JSON.stringify(fixtureConfig(), null, 2)}\n`);
  await writeFile(path.join(fixtureRoot, "02_prompts/chatpack/alpha/one.md"), "# Original prompt\n");

  const source = fixtureConfig();
  const deleteSubtypePayload = {
    dialogueTypes: [{ ...source.dialogueTypes[0], subtypes: [] }, source.dialogueTypes[1]],
    enhancers: source.enhancers
  };
  await assert.rejects(() => prepareChatPackEdits({ repoRoot: fixtureRoot, payload: deleteSubtypePayload }), /Missing existing subtype/);

  const subtypeWrites = await prepareChatPackEdits({
    repoRoot: fixtureRoot,
    payload: { ...deleteSubtypePayload, editorMode: "category" }
  });
  await writePreparedEdits(subtypeWrites);
  let config = JSON.parse(await readFile(path.join(fixtureRoot, "00_config/chatpack.config.json"), "utf8"));
  assert.deepEqual(config.dialogueTypes[0].subtypes, []);
  assert.equal(await readFile(path.join(fixtureRoot, "02_prompts/chatpack/alpha/one.md"), "utf8"), "# Original prompt\n");

  await writeFile(path.join(fixtureRoot, "00_config/chatpack.config.json"), `${JSON.stringify(source, null, 2)}\n`);
  const typeWrites = await prepareChatPackEdits({
    repoRoot: fixtureRoot,
    payload: { dialogueTypes: [source.dialogueTypes[1]], enhancers: source.enhancers, allowDelete: true }
  });
  await writePreparedEdits(typeWrites);
  config = JSON.parse(await readFile(path.join(fixtureRoot, "00_config/chatpack.config.json"), "utf8"));
  assert.deepEqual(config.dialogueTypes.map((type) => type.id), ["beta"]);
  assert.equal(await readFile(path.join(fixtureRoot, "02_prompts/chatpack/alpha/one.md"), "utf8"), "# Original prompt\n");
});

test("editor protects managed prompts and still allows editable fields", async (context) => {
  await rm(fixtureRoot, { recursive: true, force: true });
  context.after(() => rm(fixtureRoot, { recursive: true, force: true }));
  await mkdir(path.join(fixtureRoot, "00_config"), { recursive: true });
  await mkdir(path.join(fixtureRoot, "02_prompts/chatpack/alpha"), { recursive: true });
  await writeFile(path.join(fixtureRoot, "00_config/chatpack.config.json"), `${JSON.stringify(fixtureConfig(), null, 2)}\n`);
  await writeFile(path.join(fixtureRoot, "02_prompts/chatpack/alpha/one.md"), "# Managed prompt\n");
  await writeFile(
    path.join(fixtureRoot, "00_config/prompt-assets.json"),
    `${JSON.stringify({ schema_version: "learn-x-prompt-assets/v1", assets: { "learn-x.demo": { tier: "P0", local_path: "02_prompts/chatpack/alpha/one.md", synced: { document_id: "doc", revision: 1, sha256: "0".repeat(64), at: "2026-09-16T00:00:00.000Z" } } } }, null, 2)}\n`
  );
  const source = fixtureConfig();
  const base = { dialogueTypes: source.dialogueTypes, enhancers: source.enhancers };

  await assert.rejects(
    () => prepareChatPackEdits({ repoRoot: fixtureRoot, payload: { ...base, prompt: { kind: "subtype", id: "alpha.one", content: "# tampered" } } }),
    /受治理 Prompt 正文由飞书维护/
  );

  const renamed = structuredClone(base);
  renamed.dialogueTypes[0].subtypes[0] = { ...renamed.dialogueTypes[0].subtypes[0], previousId: "alpha.one", id: "alpha.renamed" };
  await assert.rejects(() => prepareChatPackEdits({ repoRoot: fixtureRoot, payload: renamed }), /不可移动、改 ID 或删除/);

  const deleted = { dialogueTypes: [{ ...source.dialogueTypes[0], subtypes: [] }, source.dialogueTypes[1]], enhancers: source.enhancers, editorMode: "category" };
  await assert.rejects(() => prepareChatPackEdits({ repoRoot: fixtureRoot, payload: deleted }), /不可移动、改 ID 或删除/);

  const renamedField = structuredClone(base);
  renamedField.dialogueTypes[0].subtypes[0] = { ...renamedField.dialogueTypes[0].subtypes[0], name: "新名字" };
  const writes = await prepareChatPackEdits({ repoRoot: fixtureRoot, payload: renamedField });
  assert.equal(writes.some((item) => item.path.endsWith("02_prompts/chatpack/alpha/one.md")), false);
});

function fixtureConfig() {
  return {
    contextBudget: {},
    dialogueTypes: [
      {
        id: "alpha",
        name: "第一类",
        subtypes: [{ id: "alpha.one", name: "子类型", summary: "说明", recommendedSources: [] }]
      },
      { id: "beta", name: "第二类", subtypes: [] }
    ],
    enhancers: [{ id: "length-1", name: "长度", group: "length", summary: "说明" }]
  };
}
