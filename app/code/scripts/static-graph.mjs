import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";
import createDOMPurify from "dompurify";
import { JSDOM } from "jsdom";
import { buildUsageView, readLocalUsageStore, readUsageBaseline } from "./chatpack-usage.mjs";
import { readPromptAssets } from "./prompt-assets.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const configPath = path.join(repoRoot, "00_config/learn-x.config.json");
const chatPackConfigPath = path.join(repoRoot, "00_config/chatpack.config.json");
const window = new JSDOM("").window;
const DOMPurify = createDOMPurify(window);
const markdown = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: true,
  breaks: false
});
markdown.linkify.set({ fuzzyLink: false });
const defaultLinkOpen =
  markdown.renderer.rules.link_open ||
  ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options));

markdown.renderer.rules.link_open = (tokens, index, options, env, self) => {
  const token = tokens[index];
  const href = token.attrGet("href") || "";

  const isHttpLink = /^https?:\/\//i.test(href);
  if (href.startsWith("learnx://") || (!isHttpLink && (href.endsWith(".md") || href.includes(".md#")))) {
    const target = href.startsWith("learnx://")
      ? decodeURIComponent(href.replace("learnx://", ""))
      : normalizeMarkdownLink(href);
    token.attrSet("href", "#");
    token.attrSet("class", "wiki-link");
    token.attrSet("data-target", target);
  } else if (isHttpLink) {
    token.attrSet("target", "_blank");
    token.attrSet("rel", "noreferrer");
  }

  return defaultLinkOpen(tokens, index, options, env, self);
};

const IGNORED_DIRS = new Set([
  ".git",
  ".agents",
  ".skills",
  "node_modules",
  "dist",
  "03_input",
  "04_output",
  "build",
  ".next",
  ".vite"
]);
const IGNORED_FILES = new Set(["AGENTS.md", "CONTEXT_MASTER.md"]);
const CUSTOM_CONTEXT_IGNORED_DIRS = new Set([".git", ".test-tmp", "node_modules", "dist", "build", ".next", ".vite"]);
const CUSTOM_CONTEXT_IGNORED_FILES = new Set(["AGENTS.md", "CONTEXT_MASTER.md"]);
const PROMPT_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const CHATPACK_PROMPT_ROOT = "02_prompts/chatpack";
export const PUBLIC_CHATPACK_PROMPT_IDS = Object.freeze([
  "chatpack.book-decode",
  "chatpack.first-principles",
  "chatpack.munger-soul",
  "chatpack.one-step-deeper"
]);
const PUBLIC_CHATPACK_PROMPT_SCHEMA = "learn-x-public-chatpack-prompts/v1";
const PUBLIC_PRIVATE_PREFIXES = ["Core/", "03_input/", "05_library/", ".agents/skills/learn-x-process/", ".agents/skills/learn-x-periodic-insight/", ".agents/skills/learn-x-weekly-automation/", "04_output/_dist/", "01_core/memory/", "01_core/memory-archive/", "02_prompts/chatpack/insight/"];
const CORE_TRUTH_METADATA = [
  { path: "Core/道", title: "道", kind: "dao", layer: "dao" },
  { path: "Core/法", title: "法", kind: "fa", layer: "fa" }
];
const PERIOD_OUTPUT_SUBTYPE_IDS = new Set([
  "reflective-decision.weekly-output",
  "reflective-decision.monthly-output",
  "reflective-decision.yearly-output",
  "reflective-decision.voice-insight"
]);
const PUBLIC_PRIVATE_FILES = new Set([
  "01_core/ChatGPT-自我阅读版.md",
  "03_input/_mirrors/人生核心议题.md",
  "03_input/_mirrors/flomo-top.md",
  "02_prompts/chatpack/reflective-decision/weekly-output.md",
  "02_prompts/chatpack/reflective-decision/monthly-output.md",
  "02_prompts/chatpack/reflective-decision/yearly-output.md",
  "02_prompts/chatpack/reflective-decision/voice-insight.md",
  "docs/PERIODIC_INSIGHTS.md"
]);
const TOOLTIP_MAX_CHARS = 200;

export async function readAppConfig() {
  return JSON.parse(await readFile(configPath, "utf8"));
}

export async function readChatPackConfig() {
  const config = JSON.parse(await readFile(chatPackConfigPath, "utf8"));
  validateChatPackConfig(config);
  return config;
}

export async function collectMarkdownFiles(dir = repoRoot) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (entry.isDirectory()) {
      const relativeDir = toWebPath(path.relative(repoRoot, path.join(dir, entry.name)));
      if (IGNORED_DIRS.has(entry.name) || relativeDir === "app/code" || relativeDir.startsWith("app/code/")) continue;
      files.push(...(await collectMarkdownFiles(path.join(dir, entry.name))));
      continue;
    }

    if (!entry.isFile() || !entry.name.endsWith(".md") || IGNORED_FILES.has(entry.name)) continue;
    const absolutePath = path.join(dir, entry.name);
    const relativePath = toWebPath(path.relative(repoRoot, absolutePath));
    const content = await readFile(absolutePath, "utf8");
    const info = await stat(absolutePath);
    files.push({
      path: relativePath,
      title: titleFromMarkdown(content, relativePath),
      content,
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
      links: extractLinks(content)
    });
  }

  return files.sort(compareFilePaths);
}

export async function collectCustomContextFiles(dir = repoRoot, { excludePrivate = false } = {}) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const absolutePath = path.join(dir, entry.name);
    const relativePath = toWebPath(path.relative(repoRoot, absolutePath));
    if (excludePrivate && isPublicPrivatePath(relativePath)) continue;

    if (entry.isDirectory()) {
      if (CUSTOM_CONTEXT_IGNORED_DIRS.has(entry.name)) continue;
      files.push(...(await collectCustomContextFiles(absolutePath, { excludePrivate })));
      continue;
    }

    if (!entry.isFile() || CUSTOM_CONTEXT_IGNORED_FILES.has(entry.name)) continue;
    if (!isSupportedCustomContextFile(relativePath)) continue;
    const content = await readFile(absolutePath, "utf8");
    const info = await stat(absolutePath);
    files.push({
      path: relativePath,
      title: titleFromMarkdown(content, relativePath),
      content,
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
      links: extractLinks(content)
    });
  }

  return files.sort(compareFilePaths);
}

function isSupportedCustomContextFile(relativePath) {
  const extension = path.extname(relativePath).toLowerCase();
  if (extension === ".md") return true;
  return extension === ".json" && relativePath.startsWith("04_output/_dist/");
}

export function renderMarkdown(content) {
  const withWikiLinks = content.replace(/\[\[([^\]\n]+)\]\]/g, (_match, target) => {
    const clean = target.trim();
    return `[${clean}](learnx://${encodeURIComponent(clean)})`;
  });
  const rendered = markdown.render(withWikiLinks);

  return DOMPurify.sanitize(rendered, {
    ADD_ATTR: ["target", "data-target"],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|learnx):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i
  });
}

export function filterFilesByIncludes(files, includes) {
  if (!includes.length) return files;
  return files.filter((file) =>
    includes.some((includePath) => file.path === includePath || file.path.startsWith(`${includePath}/`))
  );
}

export function buildContext(files, label = "Learn-X") {
  const generatedAt = new Date().toISOString();
  const body = files
    .map((file) => `## ${file.path}\n\n${demoteMarkdownHeadings(file.content.trim())}\n`)
    .join("\n---\n\n");

  return `# CONTEXT_MASTER\n\nSource: ${label}\nGenerated from Learn-X at ${generatedAt}.\n\n${body}\n`;
}

export async function buildGraphPayload({
  includeContent = false,
  target = "public",
  contextEnabled = true,
  publicChatPackSnapshots = {}
} = {}) {
  if (!new Set(["local", "public"]).has(target)) throw new Error(`Unknown build target: ${target}`);
  const appConfig = await readAppConfig();
  const clientAppConfig = target === "public" ? withoutCoreTruthWeights(appConfig) : appConfig;
  const sourceChatPackConfig = await readChatPackConfig();
  const promptManifest = await readPromptAssets(repoRoot, { optional: false });
  const managedPromptPaths = new Set(Object.values(promptManifest.assets).map((asset) => asset.local_path));
  const hydratedChatPackConfig = await hydrateChatPackMetadata(
    target === "public" ? publicChatPackConfig(sourceChatPackConfig) : sourceChatPackConfig,
    { target, manifest: promptManifest, publicChatPackSnapshots }
  );
  const chatPackConfig = target === "public"
    ? omitManagedPromptPaths(hydratedChatPackConfig, managedPromptPaths)
    : hydratedChatPackConfig;
  const usageBaseline = await readUsageBaseline(repoRoot);
  const usage = buildUsageView(usageBaseline, target === "local" ? await readLocalUsageStore(repoRoot) : null);
  const allFiles = await collectMarkdownFiles();
  const files = target === "public"
    ? allFiles.filter((file) => !isPublicPrivatePath(file.path) && !managedPromptPaths.has(file.path))
    : allFiles;
  const customFiles = contextEnabled
    ? await collectCustomContextFiles(repoRoot, { excludePrivate: target === "public" })
    : [];
  const visibleCustomFiles = target === "public"
    ? customFiles.filter((file) => !managedPromptPaths.has(file.path))
    : customFiles;
  const contextWeights = clientAppConfig.contextWeights || fallbackContextWeights();

  return {
    runtime: {
      target,
      canEditChatPack: target === "local",
      includesPrivateContext: target === "local",
      contextEnabled
    },
    appConfig: clientAppConfig,
    chatPackConfig: { ...chatPackConfig, usage },
    files: files.map((file) => {
      const preview = file.content.trim().split(/\n\s*\n/)[0] || "";
      const payload = {
        path: file.path,
        title: file.title,
        size: file.size,
        modifiedAt: file.modifiedAt,
        links: file.links,
        preview,
        previewHtml: renderMarkdown(preview)
      };
      if (includeContent) {
        payload.content = file.content;
        payload.html = renderMarkdown(file.content);
      }
      return payload;
    }),
    tree: buildTree(files),
    sources: buildSources(files, clientAppConfig),
    contextFiles: contextEnabled ? buildContextFiles(files, contextWeights, clientAppConfig) : [],
    customContextFiles: [
      ...buildContextFiles(visibleCustomFiles, contextWeights, clientAppConfig, { includePrompts: true, includeContent }),
      ...(target === "local" && contextEnabled ? CORE_TRUTH_METADATA.map((source) => ({
        ...source,
        label: source.path,
        size: 0,
        visibleChars: null,
        ...resolveContextWeight(source.path, contextWeights, clientAppConfig),
        external: true,
        live: true
      })) : [])
    ],
    contextWeights,
    domains: buildDomains(files, clientAppConfig),
    promptDirectory: clientAppConfig.promptDirectory || "01_meta-prompts"
  };
}

function withoutCoreTruthWeights(appConfig) {
  const contextWeights = appConfig.contextWeights;
  if (!contextWeights?.paths) return appConfig;
  return {
    ...appConfig,
    contextWeights: {
      ...contextWeights,
      paths: contextWeights.paths.filter((rule) => !/^Core\/(?:道|法)(?:\/|$)/u.test(rule.path || ""))
    }
  };
}

export async function buildContentPayload({ target = "public", contextEnabled = true } = {}) {
  if (!new Set(["local", "public"]).has(target)) throw new Error(`Unknown build target: ${target}`);
  const [allFiles, promptManifest] = await Promise.all([
    collectMarkdownFiles(),
    readPromptAssets(repoRoot, { optional: false })
  ]);
  const managedPromptPaths = new Set(Object.values(promptManifest.assets).map((asset) => asset.local_path));
  const files = target === "public"
    ? allFiles.filter((file) => !isPublicPrivatePath(file.path) && !managedPromptPaths.has(file.path))
    : allFiles;
  const customFiles = contextEnabled
    ? await collectCustomContextFiles(repoRoot, { excludePrivate: target === "public" })
    : [];

  return {
    files: contentEntries(files),
    customContextFiles: contentEntries(target === "public"
      ? customFiles.filter((file) => !managedPromptPaths.has(file.path))
      : customFiles)
  };
}

export async function buildChatPackPromptPayload({ target = "public", publicChatPackSnapshots = {} } = {}) {
  if (!new Set(["local", "public"]).has(target)) throw new Error(`Unknown build target: ${target}`);
  const sourceChatPackConfig = await readChatPackConfig();
  const config = target === "public" ? publicChatPackConfig(sourceChatPackConfig) : sourceChatPackConfig;
  const subtypes = {};
  const enhancers = {};
  const manifest = await readPromptAssets(repoRoot, { optional: false });
  const assets = {};

  await Promise.all(
    (config.dialogueTypes || []).flatMap((type) =>
      (type.subtypes || []).map(async (subtype) => {
        const promptPath = subtypePromptRelativePath(type.id, subtype.id);
        const promptId = managedPromptIdForPath(manifest, promptPath);
        const snapshot = target === "public" && promptId ? publicChatPackSnapshots[promptId] : null;
        subtypes[subtype.id] = snapshot?.content || (promptId ? "" : await readChatPackPrompt(type.id, subtype.id));
        if (promptId && !snapshot) assets[subtype.id] = managedPromptDescriptor(promptId, target);
      })
    )
  );
  await Promise.all(
    (config.enhancers || []).map(async (enhancer) => {
      const promptPath = enhancer.promptPath || `${CHATPACK_PROMPT_ROOT}/enhancers/${enhancer.id}.md`;
      const promptId = managedPromptIdForPath(manifest, promptPath);
      const snapshot = target === "public" && promptId ? publicChatPackSnapshots[promptId] : null;
      enhancers[enhancer.id] = snapshot?.content || (promptId ? "" : await readEnhancerPrompt(enhancer));
      if (promptId && !snapshot) assets[enhancer.id] = managedPromptDescriptor(promptId, target);
    })
  );

  return { subtypes, enhancers, assets };
}

export async function readPublicChatPackPromptSnapshots(filePath) {
  if (!filePath) return {};
  const payload = JSON.parse(await readFile(filePath, "utf8"));
  if (!payload || payload.schema_version !== PUBLIC_CHATPACK_PROMPT_SCHEMA ||
      !payload.assets || typeof payload.assets !== "object" || Array.isArray(payload.assets)) {
    throw new Error("Invalid public Chat Pack Prompt snapshot schema");
  }

  const actualIds = Object.keys(payload.assets).sort();
  const expectedIds = [...PUBLIC_CHATPACK_PROMPT_IDS].sort();
  if (actualIds.length !== expectedIds.length || actualIds.some((id, index) => id !== expectedIds[index])) {
    throw new Error("Public Chat Pack Prompt snapshot IDs do not match the approved allowlist");
  }

  const snapshots = {};
  for (const promptId of expectedIds) {
    const entry = payload.assets[promptId];
    const allowedFields = ["content", "prompt_fetched_at", "prompt_id", "prompt_revision", "prompt_sha256"];
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        Object.keys(entry).sort().join("\n") !== allowedFields.sort().join("\n") ||
        entry.prompt_id !== promptId || !Number.isInteger(entry.prompt_revision) || entry.prompt_revision < 1 ||
        !/^[a-f0-9]{64}$/.test(entry.prompt_sha256 || "") || typeof entry.content !== "string" || !entry.content.trim() ||
        !Number.isFinite(Date.parse(entry.prompt_fetched_at || ""))) {
      throw new Error(`Invalid public Chat Pack Prompt snapshot entry: ${promptId}`);
    }
    const actualHash = createHash("sha256").update(entry.content, "utf8").digest("hex");
    if (actualHash !== entry.prompt_sha256) throw new Error(`Public Chat Pack Prompt hash mismatch: ${promptId}`);
    snapshots[promptId] = {
      prompt_id: entry.prompt_id,
      prompt_revision: entry.prompt_revision,
      prompt_sha256: entry.prompt_sha256,
      prompt_fetched_at: entry.prompt_fetched_at,
      content: entry.content
    };
  }
  return snapshots;
}

function subtypePromptRelativePath(typeId, subtypeId) {
  return `${CHATPACK_PROMPT_ROOT}/${typeId}/${subtypeId.slice(typeId.length + 1)}.md`;
}

function managedPromptIdForPath(manifest, promptPath) {
  const clean = promptPath.replaceAll("\\", "/");
  return Object.entries(manifest.assets || {}).find(([, asset]) => asset.local_path === clean)?.[0] || null;
}

function managedPromptDescriptor(promptId, target) {
  return {
    prompt_id: promptId,
    runtime: "feishu-latest",
    ...(target === "public" ? {
      unavailable: true,
      unavailable_reason: "受治理 Prompt 需要读取飞书最新版本；公开静态版无法访问本地读取服务。"
    } : {})
  };
}

function omitManagedPromptPaths(config, managedPromptPaths) {
  const omitPath = (item) => {
    if (!managedPromptPaths.has(item.promptPath)) return item;
    const { promptPath: _promptPath, ...withoutPath } = item;
    return withoutPath;
  };
  return {
    ...config,
    dialogueTypes: (config.dialogueTypes || []).map((type) => ({
      ...type,
      subtypes: (type.subtypes || []).map(omitPath)
    })),
    enhancers: (config.enhancers || []).map(omitPath)
  };
}

function contentEntries(files) {
  return Object.fromEntries(
    files.map((file) => [
      file.path,
      {
        path: file.path,
        title: file.title,
        content: file.content,
        html: renderMarkdown(file.content),
        links: file.links
      }
    ])
  );
}

export function validateChatPackConfig(config) {
  const ids = new Set();
  for (const type of config.dialogueTypes || []) {
    assertUniqueId(type.id, ids, "dialogue type");
    if (!PROMPT_ID_PATTERN.test(type.id) || type.id.includes(".")) {
      throw new Error(`Dialogue type id must map to one directory name: ${type.id}`);
    }
    for (const subtype of type.subtypes || []) {
      assertUniqueId(subtype.id, ids, "dialogue subtype");
      if (!subtype.id.startsWith(`${type.id}.`)) {
        throw new Error(`Dialogue subtype id must start with "${type.id}.": ${subtype.id}`);
      }
      const promptSlug = subtype.id.slice(type.id.length + 1);
      if (!PROMPT_ID_PATTERN.test(promptSlug) || promptSlug.includes(".")) {
        throw new Error(`Dialogue subtype id must map to one file name: ${subtype.id}`);
      }
    }
  }
  for (const enhancer of config.enhancers || []) {
    assertUniqueId(enhancer.id, ids, "enhancer");
    if (!PROMPT_ID_PATTERN.test(enhancer.id)) {
      throw new Error(`Enhancer id must map to one file name: ${enhancer.id}`);
    }
  }
}

export function isPublicPrivatePath(filePath) {
  return (
    PUBLIC_PRIVATE_FILES.has(filePath) ||
    PUBLIC_PRIVATE_PREFIXES.some((prefix) => filePath === prefix.slice(0, -1) || filePath.startsWith(prefix))
  );
}

function publicChatPackConfig(config) {
  return {
    ...config,
    dialogueTypes: (config.dialogueTypes || []).filter((type) => !type.localOnly).map((type) => ({
      ...type,
      subtypes: (type.subtypes || [])
        .filter((subtype) => !PERIOD_OUTPUT_SUBTYPE_IDS.has(subtype.id))
        .map((subtype) => ({
          ...subtype,
          recommendedSources: (subtype.recommendedSources || []).filter((source) => !isPublicPrivatePath(source))
        }))
    }))
  };
}

async function hydrateChatPackMetadata(config, { target, manifest, publicChatPackSnapshots }) {
  const dialogueTypes = await Promise.all(
    (config.dialogueTypes || []).map(async (type) => {
      const subtypes = await Promise.all(
        (type.subtypes || []).map(async (subtype) => {
          const promptId = managedPromptIdForPath(manifest, subtypePromptRelativePath(type.id, subtype.id));
          const publicSnapshot = target === "public" && promptId && publicChatPackSnapshots[promptId];
          const protocol = promptId ? "" : await readChatPackPrompt(type.id, subtype.id);
          return {
            ...subtype,
            ...(promptId && !publicSnapshot ? { managedPrompt: managedPromptDescriptor(promptId, target) } : {}),
            tooltip: buildChatPackTooltip(subtype.summary, promptId ? "" : extractPromptTooltipSource(protocol))
          };
        })
      );
      return {
        ...type,
        tooltip: buildChatPackTooltip(type.useCases, type.outputGoal),
        subtypes
      };
    })
  );

  const enhancers = await Promise.all(
    (config.enhancers || []).map(async (enhancer) => {
      const promptPath = enhancer.promptPath || `${CHATPACK_PROMPT_ROOT}/enhancers/${enhancer.id}.md`;
      const promptId = managedPromptIdForPath(manifest, promptPath);
      const publicSnapshot = target === "public" && promptId && publicChatPackSnapshots[promptId];
      const protocol = promptId ? "" : await readEnhancerPrompt(enhancer);
      return {
        ...enhancer,
        ...(promptId && !publicSnapshot ? { managedPrompt: managedPromptDescriptor(promptId, target) } : {}),
        tooltip: buildChatPackTooltip(enhancer.summary, enhancer.applicationNote, promptId ? "" : extractPromptTooltipSource(protocol))
      };
    })
  );

  return { ...config, dialogueTypes, enhancers };
}

export function buildChatPackTooltip(...parts) {
  const seen = new Set();
  const tooltip = parts
    .map(cleanTooltipText)
    .filter(Boolean)
    .filter((part) => {
      if (seen.has(part)) return false;
      seen.add(part);
      return true;
    })
    .join(" ");
  return truncateTooltip(tooltip);
}

export function extractPromptTooltipSource(content) {
  if (typeof content !== "string") return "";
  const purpose = content.match(/^\s*>\s*Purpose:\s*(.+)$/im)?.[1];
  if (purpose) return purpose;

  const frontmatter = content.match(/^---\n([\s\S]*?)\n---/);
  const description = frontmatter?.[1].match(/^\s*description:\s*(.+)$/im)?.[1];
  if (description) return description.replace(/^["']|["']$/g, "");

  const withoutFrontmatter = frontmatter ? content.slice(frontmatter[0].length) : content;
  return (
    withoutFrontmatter
      .split(/\n\s*\n/)
      .filter(isMeaningfulPromptParagraph)
      .map(cleanTooltipText)
      .find(Boolean) || ""
  );
}

function isMeaningfulPromptParagraph(paragraph) {
  const trimmed = paragraph.trim();
  return Boolean(trimmed) && !trimmed.startsWith("#") && !/^>\s*Source:/i.test(trimmed) && !trimmed.startsWith("---");
}

function cleanTooltipText(value) {
  return String(value || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_~#>-]/g, " ")
    .replace(/^\s*(?:name|description|user_invocable):\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateTooltip(text) {
  if (!text || text.length <= TOOLTIP_MAX_CHARS) return text;
  return `${text.slice(0, TOOLTIP_MAX_CHARS - 3).trimEnd()}...`;
}

async function readChatPackPrompt(typeId, subtypeId) {
  const subtypeSlug = subtypeId.slice(typeId.length + 1);
  const promptPath = `${CHATPACK_PROMPT_ROOT}/${typeId}/${subtypeSlug}.md`;
  const absolutePath = path.resolve(repoRoot, promptPath);
  if (!absolutePath.startsWith(`${repoRoot}${path.sep}`) || !absolutePath.endsWith(".md")) {
    throw new Error(`Invalid Chat Pack prompt id: ${subtypeId}`);
  }
  try {
    return await readFile(absolutePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(`Missing Chat Pack prompt file for ${subtypeId}: ${promptPath}`);
    }
    throw error;
  }
}

async function readEnhancerPrompt(enhancer) {
  const promptPath = enhancer.promptPath || `${CHATPACK_PROMPT_ROOT}/enhancers/${enhancer.id}.md`;
  const absolutePath = path.resolve(repoRoot, promptPath);
  if (!absolutePath.startsWith(`${repoRoot}${path.sep}`) || !absolutePath.endsWith(".md")) {
    throw new Error(`Invalid enhancer prompt path: ${enhancer.id}`);
  }
  try {
    return await readFile(absolutePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(`Missing enhancer prompt file for ${enhancer.id}: ${promptPath}`);
    }
    throw error;
  }
}

function assertUniqueId(id, ids, label) {
  if (!id) throw new Error(`Missing ${label} id`);
  if (ids.has(id)) throw new Error(`Duplicate ${label} id: ${id}`);
  ids.add(id);
}

function titleFromMarkdown(content, fallback) {
  const heading = content.match(/^#\s+(.+)$/m);
  return heading ? heading[1].trim() : path.basename(fallback, ".md");
}

function extractLinks(content) {
  const links = new Set();
  const wikiPattern = /\[\[([^\]\n]+)\]\]/g;
  const mdPattern = /\[[^\]\n]+\]\(([^)\n]+\.md(?:#[^)]+)?)\)/g;
  let match;

  while ((match = wikiPattern.exec(content))) links.add(match[1].trim());
  while ((match = mdPattern.exec(content))) links.add(decodeURI(match[1].trim()));
  return [...links];
}

function normalizeMarkdownLink(href) {
  const [withoutHash] = href.split("#");
  return decodeURIComponent(withoutHash).replace(/^\.\//, "");
}

function buildTree(files) {
  const root = { name: "Learn-X", type: "root", children: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    let cursor = root;
    for (const [index, part] of parts.entries()) {
      const isFile = index === parts.length - 1;
      let node = cursor.children.find((child) => child.name === part);
      if (!node) {
        node = {
          name: part,
          type: isFile ? "file" : "folder",
          path: isFile ? file.path : undefined,
          children: isFile ? undefined : []
        };
        cursor.children.push(node);
      }
      if (!isFile) cursor = node;
    }
  }
  return root;
}

function buildSources() {
  return [{ path: "README.md", label: "README.md", type: "file" }];
}

function buildDomains() { return []; }

function buildContextFiles(files, weightConfig, appConfig, options = {}) {
  const promptDirectory = appConfig.promptDirectory || "01_meta-prompts";

  return files
    .filter((file) => {
      const parts = file.path.split("/");
      return (options.includePrompts || parts[0] !== promptDirectory) && file.path !== "AGENTS.md";
    })
    .map((file) => {
      const payload = {
        path: file.path,
        label: file.path,
        title: file.title,
        size: file.size,
        visibleChars: Array.from(file.content.replace(/\s/gu, "")).length,
        ...resolveContextWeight(file.path, weightConfig, appConfig)
      };
      if (options.includeContent) payload.content = file.content;
      return payload;
    });
}

function resolveContextWeight(filePath, weightConfig, appConfig) {
  const inferredLayer = inferLayer(filePath, appConfig);
  const matchedRule = findWeightRule(filePath, weightConfig.paths || []);
  const layer = matchedRule?.layer || inferredLayer;
  const layerConfig = weightConfig.layers?.[layer] || {};
  const defaults = weightConfig.defaults || {};

  return {
    layer,
    baseWeight: matchedRule?.baseWeight ?? layerConfig.baseWeight ?? defaults.baseWeight ?? 50,
    tags: matchedRule?.tags || layerConfig.tags || [],
    modeMultipliers: {
      ...(defaults.modeMultipliers || {}),
      ...(layerConfig.modeMultipliers || {}),
      ...(matchedRule?.modeMultipliers || {})
    },
    defaultStrategy: matchedRule?.defaultStrategy || layerConfig.defaultStrategy || defaults.defaultStrategy || "normal"
  };
}

function inferLayer(filePath, appConfig) {
  const parts = filePath.split("/");
  if (filePath === "Core/道") return "dao";
  if (filePath === "Core/法") return "fa";
  if (parts[0] === "output" && parts[1] === "memory") return "memory";
  if (filePath === "README.md" || (parts[0] === "01_core" && parts[1] === "道")) return "dao";
  if (parts[0] === "01_core" && parts[1] === "法" && (parts[2] === "read" || parts[2] === "theme-read")) return "read";
  if (parts[0] === "01_core" && parts[1] === "法") return "fa";
  if (parts[0] === appConfig.promptDirectory) return "prompt";
  return "shu";
}

function findWeightRule(filePath, rules) {
  return rules.find((rule) => matchPathRule(filePath, rule.path));
}

function matchPathRule(filePath, pattern) {
  if (!pattern) return false;
  if (pattern === filePath) return true;

  let regex = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    const next = pattern[index + 1];
    if (char === "*" && next === "*") {
      regex += ".*";
      index += 1;
    } else if (char === "*") {
      regex += "[^/]*";
    } else {
      regex += char.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${regex}$`).test(filePath);
}

function compareFilePaths(a, b) {
  const aDepth = a.path.split("/").length;
  const bDepth = b.path.split("/").length;
  if (aDepth !== bDepth) return aDepth - bDepth;
  return a.path.localeCompare(b.path, "zh-Hans-CN");
}

function demoteMarkdownHeadings(content) {
  return content.replace(/^(#{1,6})\s+/gm, (match, hashes) => {
    const level = Math.min(hashes.length + 2, 6);
    return `${"#".repeat(level)} `;
  });
}

function fallbackContextWeights() {
  return {
    defaults: { baseWeight: 50, defaultStrategy: "normal", modeMultipliers: {} },
    layers: {},
    paths: []
  };
}

function toWebPath(filePath) {
  return filePath.split(path.sep).join("/");
}
