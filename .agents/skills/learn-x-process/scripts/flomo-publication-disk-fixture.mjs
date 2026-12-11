// Test harness only: creates its own OS temporary directory; no production paths.
// Single-process fault injection validates protocol order, not power loss,
// legacy writers, uncoordinated readers, symlink races, or production locking.
import { mkdtemp, mkdir, readFile, writeFile, rename, rm, open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { preparePublication, resumePublication, rollbackPublication } from './flomo-publication-candidate.mjs';

const names = ['snapshot', 'ledger', 'catalog', 'week', 'source', 'pin', 'active', 'binding'];
export async function createSyntheticPublicationFixture(old) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'flomo-publication-fixture-'));
  await mkdir(path.join(root, 'files'));
  const file = (n) => path.join(root, 'files', n);
  const read = async () => Object.fromEntries(await Promise.all(names.map(async (n) => [n, await readFile(file(n), 'utf8')])));
  const atomic = async (target, value) => {
    const temp = `${target}.${randomUUID()}.tmp`;
    await writeFile(temp, value, { mode: 0o600, flag: 'wx' });
    await rename(temp, target);
  };
  for (const n of names) await writeFile(file(n), old[n], { mode: 0o600, flag: 'wx' });
  const intentPath = path.join(root, 'intent.json');
  const setIntent = (v) => atomic(intentPath, JSON.stringify(v));
  async function locked(fn) {
    const lock = path.join(root, 'lock');
    const handle = await open(lock, 'wx', 0o600);
    try { return await fn(); } finally { await handle.close(); await rm(lock); }
  }
  async function run(direction, onWrite = () => {}) {
    return locked(async () => {
      const intent = JSON.parse(await readFile(intentPath, 'utf8'));
      const original = await read(), simulated = { ...original }, steps = [];
      const action = direction === 'forward' ? resumePublication : rollbackPublication;
      action(simulated, intent, { onWrite: (n) => steps.push([n, simulated[n]]) });
      for (const [n, bytes] of steps) {
        // Compare each target immediately before replacing it, not only at start.
        if (await readFile(file(n), 'utf8') !== original[n]) throw Error('publication-conflict');
        await atomic(file(n), bytes);
        onWrite(n);
      }
      const actual = await read();
      if (JSON.stringify(actual) !== JSON.stringify(simulated)) throw Error('readback-failed');
      if (direction === 'forward') await setIntent(intent);
    });
  }
  return {
    read, intent: async () => JSON.parse(await readFile(intentPath, 'utf8')),
    prepare: (next) => locked(async () => { await setIntent(preparePublication(await read(), next, 'synthetic')); }),
    forward: (onWrite) => run('forward', onWrite), rollback: (onWrite) => run('rollback', onWrite),
    destroy: () => rm(root, { recursive: true, force: true })
  };
}
