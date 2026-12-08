import { createHash, randomUUID } from 'node:crypto';

// Pure reconciliation candidate. Exact time/content is a hint, not proof that
// a deleted note was not replaced by an identical one between exports.
export function reconcileExportIdentity(previous, current, { makeId = randomUUID } = {}) {
  if (!Array.isArray(previous) || !Array.isArray(current)) throw new Error('flomo-identity-records-invalid');
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const ids = new Set();
  function fields(record, prior) {
    if (!record || typeof record.body !== 'string' || typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt))) throw new Error('flomo-identity-record-invalid');
    const digest = createHash('sha256').update(record.body).digest('hex');
    if (record.bodyHash !== undefined && record.bodyHash !== digest) throw new Error('flomo-identity-body-hash-mismatch');
    if (prior) {
      if (!uuid.test(record.localId || '') || ids.has(record.localId)) throw new Error('flomo-identity-previous-invalid');
      ids.add(record.localId);
    }
    return `${new Date(record.createdAt).toISOString()}\0${digest}`;
  }
  const oldGroups = new Map(), newGroups = new Map();
  for (const item of previous) { const key = fields(item, true); oldGroups.set(key, [...(oldGroups.get(key) || []), item]); }
  for (const item of current) { const key = fields(item, false); newGroups.set(key, (newGroups.get(key) || 0) + 1); }
  const used = new Set();
  return current.map((record) => {
    const key = fields(record, false), old = oldGroups.get(key) || [];
    const tentative = old.length === 1 && newGroups.get(key) === 1;
    const localId = tentative ? old[0].localId : makeId();
    if (!uuid.test(localId || '') || used.has(localId) || (!tentative && ids.has(localId))) throw new Error('flomo-identity-generated-invalid');
    used.add(localId);
    return { ...record, localId, identityStatus: 'ambiguous', historyUsable: false,
      identityEvidence: tentative ? 'time-and-content-hint' : 'unproven' };
  });
}
