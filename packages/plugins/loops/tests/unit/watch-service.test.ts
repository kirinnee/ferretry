import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { err } from '@ferretry/std';
import { MAX_WATCHES } from '../../contract/index.ts';
import { LoopsStoreError } from '../../daemon/lib/store.ts';
import type { Asker } from '../../daemon/lib/watch/approval.ts';
import { specDigest } from '../../daemon/lib/watch/approval.ts';
import { WatchService } from '../../daemon/lib/watch/service.ts';
import type { WatchStore } from '../../daemon/lib/watch/store.ts';
import { spec, T0, timerRig } from '../support/watch-rig.ts';

const OWNER: Asker = {
  caller: { kind: 'owner' },
  governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) } as never,
};

async function serviceRig(wrap: (store: WatchStore) => WatchStore = store => store) {
  const r = await timerRig();
  const service = new WatchService({
    store: wrap(r.store),
    clock: r.time.clock,
    github: undefined,
    resolveFerret: async () => ({ kind: 'ferret', id: 'fy-lead' as never }),
    abort: () => undefined,
  });
  return { ...r, service };
}

/** The same store with one method answering as the test says. */
const overriding = (store: WatchStore, over: Partial<Record<keyof WatchStore, unknown>>): WatchStore =>
  Object.assign(Object.create(store) as WatchStore, over);

const refusal = async (promise: Promise<unknown>): Promise<ApiError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('the watch service refuses with a sentence', () => {
  test('a machine that already holds the most watches takes no more, and says to stop one first', async () => {
    const r = await serviceRig(store => overriding(store, { countActive: async () => MAX_WATCHES }));
    const refused = await refusal(r.service.start(OWNER, 'req-1', 'F1', { spec: spec() }));
    expect(refused.status).toBe(409);
    expect(refused.message).toContain(`${String(MAX_WATCHES)} watches`);
    expect(refused.message).toContain('stop one first');
    expect(await r.store.get('F1')).toBeUndefined();
  });

  test('an approval that loses the race with a stop (the row stopped after it was read) is stale, and nothing is approved', async () => {
    const watch = spec();
    const r = await serviceRig(store => overriding(store, { approve: async () => 'stale' }));
    await r.start('F1', watch, false);
    const refused = await refusal(r.service.approve(OWNER, 'req-2', 'F1', { digest: specDigest(watch) }));
    expect(refused.status).toBe(409);
    expect(refused.message).toBe("F1's watch is not running");
    expect((await r.store.get('F1'))?.approvedDigest).toBeNull();
  });
});

describe('the watch store', () => {
  test('recent lists the checks a watch has made, newest first, as instants', async () => {
    const r = await timerRig();
    await r.start('F1', spec(), true);
    await r.fire();
    r.time.advance(60_000);
    await r.fire();
    const recent = await r.store.recent('F1', 5);
    expect(recent).toHaveLength(2);
    expect(recent.map(check => check.outcome)).toEqual(['quiet', 'quiet']);
    expect(Date.parse(recent[0]!.tickAt)).toBe(T0 + 60_000);
    expect(Date.parse(recent[1]!.tickAt)).toBe(T0);
    expect(Date.parse(recent[0]!.at)).toBeGreaterThanOrEqual(Date.parse(recent[0]!.tickAt));
    expect(await r.store.recent('F9', 5)).toEqual([]);
  });

  test('a database that fails (neither stale nor a replay) is an error, never a quiet no-op', async () => {
    const r = await timerRig();
    await r.start('F1', spec(), true);
    r.db.mutate = async () => err({ kind: 'failed', message: 'disk full' });
    const failed = await r.store.sent('F1', T0).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(LoopsStoreError);
    expect((failed as LoopsStoreError).failure).toEqual({ kind: 'failed', message: 'disk full' });
  });
});
