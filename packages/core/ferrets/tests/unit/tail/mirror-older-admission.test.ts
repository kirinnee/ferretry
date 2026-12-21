import { describe, expect, test } from 'bun:test';
import type { BusPeer, BusResult } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { OLDER_DEADLINE_MS, OLDER_PARALLEL, OLDER_QUEUE, createTailMirror } from '../../../tail/lib/mirror.ts';
import { nextId } from './support.ts';

const okay = (value: unknown): BusResult<unknown> => ({ ok: true, value }) as never;
const PAGE = { records: [], below: 'start', head: null };
const turns = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

/** A host whose page reads wait until the test lets them go; every other call answers at once. */
async function slowHost() {
  const clock = fixedClock();
  const mirror = createTailMirror({ newId: nextId, clock });
  const calls: { method: string; options: { deadlineMs?: number } | undefined }[] = [];
  const held: (() => void)[] = [];
  const peer = {
    call: async (_id: unknown, method: string, _body: unknown, options?: { deadlineMs?: number }) => {
      calls.push({ method, options });
      if (method === 'tails.page') {
        await new Promise<void>(resolve => held.push(resolve));
        return okay(PAGE);
      }
      if (method === 'tails.attach') return okay({ epoch: 1, seq: 3 });
      return okay({ boot: 'b', ferrets: [] });
    },
    cancel: () => undefined,
    onEvent: () => () => undefined,
    open: () => () => undefined,
  } as unknown as BusPeer<TailsApi>;
  await mirror.link(peer);
  const pages = (): number => calls.filter(call => call.method === 'tails.page').length;
  return { clock, mirror, calls, held, pages };
}

describe('reads of old rows have their own bounded admission (review point 5)', () => {
  test('at most OLDER_PARALLEL are out; the queue is bounded; the next one is told the host is busy at once; a live call is never behind them', async () => {
    const { mirror, held, pages, calls } = await slowHost();
    const reads = Array.from({ length: OLDER_PARALLEL + OLDER_QUEUE }, () => mirror.page('oak', undefined, 5));
    await turns();
    expect(pages()).toBe(OLDER_PARALLEL);
    // One more than the queue holds: not waited for, said at once.
    expect(await mirror.page('oak', undefined, 5)).toMatchObject({ ok: false, why: 'host-busy' });
    expect(pages()).toBe(OLDER_PARALLEL);
    // A live Tail call (an attach) goes out and is answered while every place of the old reads is taken.
    mirror.attach('oak', 'fake', '/x.jsonl');
    await turns();
    expect(calls.some(call => call.method === 'tails.attach')).toBe(true);
    // Letting them go, the queue drains in turn and every read is answered with rows.
    for (let round = 0; round < 10; round += 1) {
      for (const release of held.splice(0)) release();
      await turns();
    }
    expect((await Promise.all(reads)).every(answer => answer.ok)).toBe(true);
    expect(pages()).toBe(OLDER_PARALLEL + OLDER_QUEUE);
  });

  test('the wait for a place is inside the same deadline: a read admitted late asks the host only for what is left; one never admitted is busy at the deadline', async () => {
    const { clock, mirror, held, calls, pages } = await slowHost();
    const first = Array.from({ length: OLDER_PARALLEL }, () => mirror.page('oak', undefined, 5));
    const late = mirror.page('oak', undefined, 5);
    const never = mirror.page('oak', undefined, 5);
    await turns();
    await clock.advance(3_000);
    held.shift()?.();
    await turns();
    // `late` took the freed place with 2 s of its 5 s left; its answer is still waiting for the host.
    expect(pages()).toBe(OLDER_PARALLEL + 1);
    expect(calls.filter(call => call.method === 'tails.page').at(-1)?.options?.deadlineMs).toBe(
      OLDER_DEADLINE_MS - 3_000,
    );
    await clock.advance(OLDER_DEADLINE_MS - 3_000);
    // `never` waited its whole deadline without a place: told busy, and no call was ever made for it.
    expect(await never).toMatchObject({ ok: false, why: 'host-busy' });
    expect(pages()).toBe(OLDER_PARALLEL + 1);
    for (let round = 0; round < 5; round += 1) {
      for (const release of held.splice(0)) release();
      await turns();
    }
    await Promise.allSettled([...first, late]);
  });
});
