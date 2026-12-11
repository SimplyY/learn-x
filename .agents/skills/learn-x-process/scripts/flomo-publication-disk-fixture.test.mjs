import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyntheticPublicationFixture } from './flomo-publication-disk-fixture.mjs';

const names = ['snapshot', 'ledger', 'catalog', 'week', 'source', 'pin', 'active', 'binding'];
const generation = (prefix) => Object.fromEntries(names.map((n) => [n, `${prefix}-${n}`]));

test('temporary-disk intent enables resume or rollback after every atomic replacement', async () => {
  for (let cut = 1; cut <= names.length; cut++) {
    for (const direction of ['forward', 'rollback']) {
      const old = generation('old'), next = generation('new'), f = await createSyntheticPublicationFixture(old);
      try {
        await f.prepare(next); let count = 0;
        await assert.rejects(f.forward(() => { if (++count === cut) throw Error('interrupted'); }), /interrupted/);
        assert.equal((await f.intent()).phase, 'prepared');
        await f[direction](); assert.deepEqual(await f.read(), direction === 'forward' ? next : old);
        await f[direction](); assert.deepEqual(await f.read(), direction === 'forward' ? next : old);
      } finally { await f.destroy(); }
    }
  }
});
