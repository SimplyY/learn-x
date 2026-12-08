import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileExportIdentity } from './flomo-export-identity-candidate.mjs';
const a = '123e4567-e89b-42d3-a456-426614174001';
const b = '123e4567-e89b-42d3-a456-426614174002';
const c = '123e4567-e89b-42d3-a456-426614174003';
const record = (body = 'synthetic', createdAt = '2026-12-06T08:00:00.000Z') => ({ body, createdAt });
test('same-time identical notes remain distinct with fresh IDs and blocked history', () => {
  let n = 0; const out = reconcileExportIdentity([], [record(), record()], { makeId: () => [a,b][n++] });
  assert.deepEqual(out.map(x => x.localId), [a,b]); assert.ok(out.every(x => !x.historyUsable && x.identityStatus === 'ambiguous'));
});
test('an exact unique match is only tentative, not proof of historical identity', () => {
  const [out] = reconcileExportIdentity([{ ...record(), localId: a }], [record()]);
  assert.equal(out.localId, a); assert.equal(out.historyUsable, false); assert.equal(out.identityEvidence, 'time-and-content-hint');
});
test('same-second duplicates never inherit old keys based on order', () => {
  let n = 0; const out = reconcileExportIdentity([{ ...record(), localId: a }, { ...record(), localId: b }], [record(),record()], { makeId: () => [c,'123e4567-e89b-42d3-a456-426614174004'][n++] });
  assert.equal(out.length,2); assert.ok(out.every(x => ![a,b].includes(x.localId) && !x.historyUsable));
});
test('changed body does not infer identity from timestamp alone', () => {
  const [out] = reconcileExportIdentity([{ ...record(), localId: a }], [record('edited')], { makeId: () => b });
  assert.equal(out.localId,b); assert.equal(out.historyUsable,false);
});
test('duplicate old IDs, reused generated IDs and mismatched hashes fail closed', () => {
  assert.throws(() => reconcileExportIdentity([{ ...record(),localId:a }, { ...record('different'),localId:a }], []));
  assert.throws(() => reconcileExportIdentity([{ ...record(),localId:a }], [record('new')], { makeId: () => a }));
  assert.throws(() => reconcileExportIdentity([], [{ ...record(),bodyHash:'wrong' }]));
});
test('different timestamp prevents identical text from inheriting a key', () => {
  const [out] = reconcileExportIdentity([{ ...record(),localId:a }], [record('synthetic','2026-12-07T08:00:00.000Z')], { makeId: () => b });
  assert.equal(out.localId,b); assert.equal(out.historyUsable,false);
});
