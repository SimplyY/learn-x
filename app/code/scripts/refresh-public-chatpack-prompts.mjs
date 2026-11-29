import { execFileSync } from "node:child_process";
import { rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { PUBLIC_CHATPACK_PROMPT_IDS, readPublicChatPackPromptSnapshots } from "./static-graph.mjs";

const destination = path.resolve("00_config/public-chatpack-prompts.json");
const previous = await readPublicChatPackPromptSnapshots(destination);
const assets = {};
for (const id of PUBLIC_CHATPACK_PROMPT_IDS) {
  const result = JSON.parse(execFileSync("node", ["/Users/yuwei/code/skills/prompt-governance/scripts/fetch-prompt.mjs", id], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 }));
  const { prompt_id, prompt_revision, prompt_sha256, prompt_fetched_at, content } = result;
  if (prompt_id !== id) throw new Error(`Prompt identity mismatch: ${id}`);
  assets[id] = previous[id]?.prompt_sha256 === prompt_sha256 && previous[id]?.prompt_revision === prompt_revision
    ? previous[id] : { prompt_id, prompt_revision, prompt_sha256, prompt_fetched_at, content };
}
const temporary = `${destination}.${process.pid}.tmp`;
try {
  await writeFile(temporary, JSON.stringify({ schema_version: "learn-x-public-chatpack-prompts/v1", assets }), { flag: "wx" });
  await readPublicChatPackPromptSnapshots(temporary);
  await rename(temporary, destination);
} catch (error) {
  await rm(temporary, { force: true });
  throw error;
}
console.log(`Refreshed ${Object.keys(assets).length} public Chat Pack Prompt snapshots.`);
