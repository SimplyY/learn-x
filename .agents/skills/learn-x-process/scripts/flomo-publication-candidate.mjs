// Synthetic protocol model only. No filesystem or production entry point.
// Each operation models one atomic file replacement; this is not a lock,
// transaction implementation, or a proof against legacy writers/readers.
import { createHash } from 'node:crypto';

const names = ['snapshot', 'ledger', 'catalog', 'week', 'source', 'pin', 'active', 'binding'];
const hash = (value) => value === null ? null : createHash('sha256').update(value).digest('hex');
const clone = (v) => structuredClone(v);

export function preparePublication(files, next, generation) {
  if (!generation || typeof generation !== 'string' || names.some((n) => !(n in files) || !(n in next))) throw new Error('invalid-transaction');
  const before = {}, after = {};
  for (const name of names) {
    if (![files[name], next[name]].every((x) => x === null || typeof x === 'string')) throw new Error('invalid-artifact');
    before[name] = files[name]; after[name] = next[name];
  }
  return { version: 1, generation, phase: 'prepared', before, after,
    beforeHash: Object.fromEntries(names.map((n) => [n, hash(before[n])])),
    afterHash: Object.fromEntries(names.map((n) => [n, hash(after[n])])) };
}

// Caller serializes all access. An unexpected value aborts before ANY changes.
// Crash tests resume or roll back using only a durable, validated intent.
function validate(files, intent) {
  if (intent?.version !== 1 || !['prepared', 'committed'].includes(intent.phase)) throw new Error('invalid-intent');
  for (const n of names) {
    if (hash(intent.before[n]) !== intent.beforeHash[n] || hash(intent.after[n]) !== intent.afterHash[n]) throw new Error('corrupt-intent');
    const current = hash(files[n]);
    if (current !== intent.beforeHash[n] && current !== intent.afterHash[n]) throw new Error('publication-conflict');
  }
}

export function resumePublication(files, intent, { onWrite = () => {} } = {}) {
  validate(files, intent);
  if (intent.phase === 'committed') {
    if (names.some((n) => hash(files[n]) !== intent.afterHash[n])) throw new Error('committed-generation-mismatch');
    return { files, intent };
  }
  for (const n of names) {
    if (hash(files[n]) !== intent.afterHash[n]) {
      files[n] = intent.after[n];
      onWrite(n);
    }
  }
  if (names.some((n) => hash(files[n]) !== intent.afterHash[n])) throw new Error('readback-failed');
  intent.phase = 'committed';
  return { files, intent };
}

export function rollbackPublication(files, intent, { onWrite = () => {} } = {}) {
  validate(files, intent);
  if (intent.phase === 'committed') throw new Error('already-committed');
  for (const n of [...names].reverse()) {
    if (hash(files[n]) !== intent.beforeHash[n]) { files[n] = intent.before[n]; onWrite(n); }
  }
  return clone(files);
}
