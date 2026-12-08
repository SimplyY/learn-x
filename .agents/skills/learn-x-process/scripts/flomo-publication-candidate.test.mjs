import test from 'node:test';
import assert from 'node:assert/strict';
import { preparePublication, resumePublication, rollbackPublication } from './flomo-publication-candidate.mjs';

const names = ['snapshot', 'ledger', 'catalog', 'week', 'source', 'pin', 'active', 'binding'];
const generation = (prefix) => Object.fromEntries(names.map((n) => [n, `${prefix}-${n}`]));

test('all same-generation artifacts are read back before committing; replay is idempotent', () => {
  const files = generation('old'), next = generation('new'), intent = preparePublication(files, next, 'test-generation');
  resumePublication(files, intent);
  assert.deepEqual(files, next); assert.equal(intent.phase, 'committed');
  resumePublication(files, intent, { onWrite: () => { throw Error('unexpected write'); } });
});

test('each interrupted replacement can be resumed or rolled back without losing old bytes', () => {
  for (let interruption = 1; interruption <= names.length; interruption++) {
    const old = generation('old'), next = generation('new'), files = { ...old }, intent = preparePublication(files, next, 'g');
    let writes = 0;
    assert.throws(() => resumePublication(files, intent, { onWrite: () => { if (++writes === interruption) throw Error('interrupted'); } }), /interrupted/);
    const forResume = structuredClone(files), resumeIntent = structuredClone(intent);
    resumePublication(forResume, resumeIntent); assert.deepEqual(forResume, next);
    rollbackPublication(files, intent); assert.deepEqual(files, old);
    rollbackPublication(files, intent); assert.deepEqual(files, old);
  }
});

test('concurrent unknown change fails before either resume or rollback modifies artifacts', () => {
  const files = generation('old'), next = generation('new'), intent = preparePublication(files, next, 'g');
  files.week = 'external-edit'; const before = structuredClone(files);
  assert.throws(() => resumePublication(files, intent), /publication-conflict/);
  assert.throws(() => rollbackPublication(files, intent), /publication-conflict/);
  assert.deepEqual(files, before);
});

test('modified intent and changed committed generation fail closed', () => {
  const files = generation('old'), next = generation('new'), intent = preparePublication(files, next, 'g');
  intent.after.week = 'tampered'; assert.throws(() => resumePublication(files, intent), /corrupt-intent/);
  const valid = preparePublication(files, next, 'g'); resumePublication(files, valid); files.active = 'old-active';
  assert.throws(() => resumePublication(files, valid), /committed-generation-mismatch/);
  assert.throws(() => rollbackPublication(files, valid), /already-committed/);
});
