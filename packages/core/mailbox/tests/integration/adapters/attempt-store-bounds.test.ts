import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStateStore, type AttemptState } from '../../../daemon/adapters/attempt-store.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';

const at = instantFromEpochMs(1_000);
const BODY = 'x'.repeat(237_600);
const MB = 1024 * 1024;

/** A finished send (unconfirmed) that still carries its prose: the kind a rewrite may drop. */
const finished = (n: number): SendEntry => ({
  sendId: `finished-${n}`,
  text: BODY,
  order: ['typed'],
  attempts: [{ n: 1, channel: 'typed', typedText: BODY, at, phase: 'unconfirmed', handedAt: at, reason: 'invented' }],
});

async function world(failWrites: boolean) {
  const base = new MemoryStateFolder().port([AttemptsFile]);
  let rewrites = 0;
  const state: AttemptState = {
    append: base.append.bind(base),
    lines: base.lines.bind(base),
    write: async (...args) => {
      if (failWrites) throw new Error('invented compaction failure');
      rewrites += 1;
      await base.write(...args);
    },
  };
  // A keep count no test reaches, so only the byte bound can drop a finished send.
  const store = await AttemptStateStore.open(state, 'invented-ferret', { keepFinished: 10_000 });
  return { store, base, rewrites: () => rewrites };
}

test('a rewrite past the compaction bound drops the oldest finished sends until the live set is half the bound', async () => {
  const { store, base, rewrites } = await world(false);
  // 45 finished sends of about 475 KB each are over half the bound (20 MB) and still under the live limit for new ones.
  const count = 45;
  for (let n = 0; n < count; n += 1) await store.put(finished(n));
  // Each later write of the newest send appends its whole entry again, as its moves do, until the file passes the bound.
  for (let n = 0; rewrites() === 0 && n < 400; n += 1) await store.put(finished(count - 1));
  expect(rewrites()).toBeGreaterThan(0);
  expect(await store.get('finished-0')).toBeUndefined();
  expect((await store.get(`finished-${count - 1}`))?.text).toBe(BODY);
  expect((await base.version(AttemptsFile, 'invented-ferret'))?.size ?? 0).toBeLessThan(40 * MB);
});

test('when every rewrite fails, the store refuses with that failure once an append would pass the file bound', async () => {
  const { store } = await world(true);
  let refused: unknown;
  for (let n = 0; n < 400 && refused === undefined; n += 1)
    await store.put(finished(n % 45)).catch(error => {
      refused = error;
    });
  expect((refused as Error | undefined)?.message).toBe('invented compaction failure');
});
