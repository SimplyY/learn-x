import { assertCompleteFlomoExportSnapshot, verifiedFlomoExportPinnedIds } from "./lib/flomo-official-export.mjs";
import { learnXGeneratedReason } from "./lib/flomo-filter.mjs";
import { isoWeekRangeShanghai, normalizeWeek } from "./collect-weread-weekly.mjs";

// Pure rendering only: activation and transactional publication are separate.
export function buildOfficialExportWeek(snapshot, { week, now = new Date() } = {}) {
  assertCompleteFlomoExportSnapshot(snapshot);
  const targetWeek = normalizeWeek(week);
  const range = isoWeekRangeShanghai(targetWeek);
  const start = range.startEpoch * 1000, end = range.endEpoch * 1000;
  const captured = Date.parse(snapshot.capturedAt);
  const checked = Date.parse(snapshot.exportEvidence.source.afterAt);
  if (!Number.isFinite(now.getTime()) || captured > now.getTime() || checked > now.getTime()) throw new Error("flomo-export-week-future-evidence");
  if (captured < start) throw new Error("flomo-export-week-not-started");
  if (now.getTime() >= end && captured < end) throw new Error("flomo-export-week-incomplete");
  const pinnedIds = verifiedFlomoExportPinnedIds(snapshot);
  const records = snapshot.records.filter((record) => {
    const created = Date.parse(record.createdAt);
    return created >= start && created < end && !pinnedIds.has(record.localId) && !learnXGeneratedReason(record.body);
  }).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.localId.localeCompare(b.localId));
  // Downstream weekly Markdown parsers interpret date-like H2 lines as new memos.
  // Fail closed instead of silently splitting or changing a user's note body.
  if (records.some((record) => /^##\s+\d{4}-\d/m.test(record.body))) throw new Error("flomo-export-week-ambiguous-heading");
  const format = (epoch) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(epoch));
  const lines = [
    `# Flomo 周输入｜${targetWeek}`, "",
    "- 时区：Asia/Shanghai",
    `- 采集范围：${format(start)} 至 ${format(end)}（不含结束时刻）`,
    "- 来源类型：Flomo 官方全库导出",
    `- 全库记录：${snapshot.coverage.observedCount} / ${snapshot.coverage.expectedCount}`,
    `- 目标周记录：${records.length}`,
    `- 活动快照 ID：${snapshot.snapshotId}`,
    `- 快照采集时间：${snapshot.capturedAt}`,
    `- 目标周状态：${captured >= end ? "完整周已结束" : "进行中，按快照时间覆盖"}`, ""
  ];
  if (!records.length) lines.push("截至快照采集时间，本周无匹配的文字笔记。", "");
  for (const [index, record] of records.entries()) {
    if (index) lines.push("---", "");
    lines.push(`## ${record.timeText}`, "", record.body || "（该笔记无可提取文字）", "");
  }
  return { week: targetWeek, snapshotId: snapshot.snapshotId, capturedAt: snapshot.capturedAt,
    status: records.length ? "ready" : "empty", count: records.length,
    summary: `官方导出快照 ${snapshot.snapshotId}；采集 ${snapshot.capturedAt}；目标周 ${targetWeek}；${records.length} 条`,
    markdown: `${lines.join("\n").trimEnd()}\n` };
}

// The caller obtains snapshot from the active pointer; a sidecar alone is not proof.
export function assertOfficialExportWeek(snapshot, { week, status, markdown, now } = {}) {
  const expected = buildOfficialExportWeek(snapshot, { week, ...(now ? { now } : {}) });
  if (!status || status.status !== expected.status || status.count !== expected.count || status.summary !== expected.summary) throw new Error("flomo-export-week-status-mismatch");
  if (expected.status === "ready" && markdown !== expected.markdown) throw new Error("flomo-export-week-file-mismatch");
  return expected;
}
