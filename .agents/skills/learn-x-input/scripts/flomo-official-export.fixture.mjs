import { createFlomoExportSnapshot, flomoExportIdentityBindingsSha256, parseOfficialFlomoHtml } from "./lib/flomo-official-export.mjs";

// Synthetic only: receipts here are test data, not evidence about a live account.
export function syntheticPinEvidence(parsed, records, ids = []) {
  return { kind: "independent-pinned-set-v1", scope: "all-notes", complete: true, identityBound: true,
    invocationId: "123e4567-e89b-42d3-a456-426614174002", recordsSha256: parsed.recordsSha256,
    identityBindingsSha256: flomoExportIdentityBindingsSha256(records),
    sourceVersion: "synthetic-v1", beforeAt: "2026-12-07T08:08:30.000Z", afterAt: "2026-12-07T08:10:30.000Z",
    countBefore: ids.length, countAfter: ids.length, idsBefore: [...ids], idsAfter: [...ids] };
}

export function exportFixture() {
  const html = `<div class="memos"><div class="memo" data-tags='["sample"]'><div class="time">2026-12-06 16:04:27</div><div class="content"><p>synthetic body</p></div><div class="files"></div></div></div>`;
  const parsed = parseOfficialFlomoHtml(html);
  const records = parsed.records.map((record) => ({ ...record, localId: "123e4567-e89b-42d3-a456-426614174001", identityStatus: "new" }));
  return createFlomoExportSnapshot({ parsed, records,
    snapshotId: "123e4567-e89b-42d3-a456-426614174000", capturedAt: "2026-12-07T08:10:00.000Z",
    download: { kind: "official-export-download-v1", invocationId: "123e4567-e89b-42d3-a456-426614174002", startedAt: "2026-12-07T08:09:00.000Z", completed: true },
    source: { kind: "independent-versioned-library-v1", scope: "all-notes", beforeAt: "2026-12-07T08:08:00.000Z", afterAt: "2026-12-07T08:11:00.000Z", countBefore: 1, countAfter: 1, versionBefore: "synthetic-v1", versionAfter: "synthetic-v1" },
    time: { kind: "source-creation-time-shanghai-seconds-v1", verified: true },
    pin: syntheticPinEvidence(parsed, records),
    fidelity: { kind: "independent-longest-body-v1", verified: true, identityBound: true, recordIndex: 0, bodyHash: records[0].bodyHash, bodyLength: records[0].body.length } });
}
