/**
 * THE ONE DOOR FOR EVERY WAKE (`WakeFile.reserveWake`): checked and written in one step; the same tick is one reservation; a stop mark,
 * a used-up limit, an unreadable file and a failed write are no wake; the 24 hours belong to the task, not to a start; a delivery that
 * is not settled counts in full however old it is. Everything runs over the real file code with the kernel's state port in memory.
 */
import { describe, expect, test } from 'bun:test';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { DEFAULT_MAX_WAKES_PER_DAY, WAKE_DAY_MS } from '../../contract/index.ts';
import { limitItemContext, limitItemTitle, limitItemWhy } from '../../daemon/lib/items/texts.ts';
import { WakeFile } from '../../daemon/lib/watch/wake-file.ts';
import { itemsRig } from '../support/items-rig.ts';
import { memoryWakeState, T0 } from '../support/watch-rig.ts';

const HOUR = 60 * 60 * 1000;

const door = (file: WakeFile, over: Partial<Parameters<WakeFile['reserveWake']>[0]> = {}) =>
  file.reserveWake({
    task: 'F1',
    generation: 1,
    nowMs: T0,
    tick: T0,
    reported: 'rule-hit: x',
    setReported: true,
    ...over,
  });

const open = async (limit: number | undefined = undefined) => {
  const state = memoryWakeState();
  const file = new WakeFile(state.port);
  expect((await file.begin({ task: 'F1', generation: 1, nowMs: T0, limit, endFilled: false })).ok).toBe(true);
  return { state, file };
};

describe('the door counts a delivery once, and refuses past the limit', () => {
  test('the same tick is one reservation, asked as often as you like', async () => {
    const { file } = await open();
    for (let i = 0; i < 5; i += 1) expect((await door(file)).kind).toBe('ok');
    const read = await file.read('F1', 1, T0);
    expect(read.ok && read.facts.inDay).toBe(1);
  });

  test('the 25th different wake is refused and the stop mark is written; after it every ask is refused, even a retry of a reserved one', async () => {
    const { file } = await open();
    for (let i = 0; i < DEFAULT_MAX_WAKES_PER_DAY; i += 1) {
      expect((await door(file, { tick: T0 + i * 60_000, nowMs: T0 + i * 60_000 })).kind).toBe('ok');
      await file.settleWake('F1', 1, T0 + i * 60_000, T0 + i * 60_000);
    }
    const last = T0 + 30 * 60_000;
    expect(await door(file, { tick: last, nowMs: last })).toEqual({ kind: 'limit', limit: DEFAULT_MAX_WAKES_PER_DAY });
    expect((await door(file, { tick: last, nowMs: last })).kind).toBe('stopped');
    expect((await door(file, { tick: T0, nowMs: last })).kind).toBe('stopped'); // a retry of a reserved wake: nothing more after the stop
    expect((await file.limitStopped()).ok).toBe(true);
  });

  test('two checks at the same moment with one wake left: exactly one gets it', async () => {
    const { file } = await open(2);
    expect((await door(file, { tick: T0 })).kind).toBe('ok');
    const [first, second] = await Promise.all([
      door(file, { tick: T0 + 60_000, nowMs: T0 + 60_000 }),
      door(file, { tick: T0 + 61_000, nowMs: T0 + 61_000 }),
    ]);
    expect([first.kind, second.kind].sort()).toEqual(['limit', 'ok']);
  });

  test('another start of the task holds the entry: this one writes nothing', async () => {
    const { file, state } = await open();
    await file.begin({ task: 'F1', generation: 2, nowMs: T0, limit: 7, endFilled: false });
    expect((await door(file, { generation: 1 })).kind).toBe('unavailable'); // a start that is not the newest writes nothing and sends nothing
    expect(state.now()?.watches.F1?.generation).toBe(2);
    expect(state.now()?.watches.F1?.wakes).toEqual([]);
  });

  test('a file that cannot be read or written is no wake, never "no limit"', async () => {
    const { file, state } = await open();
    state.unreadable();
    expect((await door(file)).kind).toBe('unavailable');
    expect((await file.read('F1', 1, T0)).ok).toBe(false);
    expect(await file.limitStopped()).toEqual({ ok: false });
  });
});

describe('the 24 hours belong to the task, and an unsettled delivery counts in full', () => {
  test('stop and start on the same day: the new start is refused in one sentence of what is used and when it frees, or takes a higher limit', async () => {
    const { file, state } = await open();
    for (let i = 0; i < DEFAULT_MAX_WAKES_PER_DAY; i += 1) {
      await door(file, { tick: T0 + i * 60_000, nowMs: T0 + i * 60_000 });
      await file.settleWake('F1', 1, T0 + i * 60_000, T0 + i * 60_000);
    }
    const now = T0 + 2 * HOUR;
    const refused = await file.begin({ task: 'F1', generation: 2, nowMs: now, limit: undefined, endFilled: false });
    expect(refused).toEqual({ ok: false, freeAt: T0 + WAKE_DAY_MS, limit: DEFAULT_MAX_WAKES_PER_DAY });
    expect((await file.begin({ task: 'F1', generation: 2, nowMs: now, limit: 48, endFilled: false })).ok).toBe(true);
    expect(state.now()?.watches.F1?.wakes).toHaveLength(DEFAULT_MAX_WAKES_PER_DAY);
    expect(state.now()?.watches.F1?.limit).toBe(48);
  });

  test('the clock went back by two hours: the stamps in the future count as used', async () => {
    const { file } = await open(2);
    await door(file, { tick: T0, nowMs: T0 });
    await door(file, { tick: T0 + 60_000, nowMs: T0 + 60_000 });
    const back = T0 - 2 * HOUR;
    expect((await door(file, { tick: back, nowMs: back })).kind).toBe('limit');
  });

  test('a delivery that arrives after 25 hours counts in the day it is really sent; a settled one of the same age does not', async () => {
    const { file, state } = await open();
    await door(file, { tick: T0, nowMs: T0 }); // never settled
    await door(file, { tick: T0 + 1000, nowMs: T0 + 1000 });
    await file.settleWake('F1', 1, T0 + 1000, T0 + 1000);
    const late = T0 + 25 * HOUR;
    const read = await file.read('F1', 1, late);
    expect(read.ok && read.facts.inDay).toBe(1); // only the unsettled one
    expect((await door(file, { tick: T0, nowMs: late })).kind).toBe('ok'); // its retry, same id
    expect(state.now()?.watches.F1?.wakes.find(wake => wake.tick === T0)?.at).toBe(late); // its time is now
    await file.settleWake('F1', 1, T0, late);
    const after = await file.read('F1', 1, late + WAKE_DAY_MS + 1);
    expect(after.ok && after.facts.inDay).toBe(0);
  });

  test('a crash between the file and the send: the retry of the same tick decides again from the reason said before it', async () => {
    const { file } = await open();
    await door(file, { reported: 'rule-hit: first' });
    expect(await door(file, { tick: T0 + 60_000, nowMs: T0 + 60_000, reported: 'rule-hit: second' })).toEqual({
      kind: 'ok',
      prev: 'rule-hit: first',
    });
    expect(await door(file, { tick: T0 + 60_000, nowMs: T0 + 90_000, reported: 'rule-hit: second' })).toEqual({
      kind: 'ok',
      prev: 'rule-hit: first',
    });
  });
});

describe('unknown is not empty', () => {
  const stop = { task: 'F12', generation: 2, limit: 24, lead: 'fy-lead' };

  test('with the wake count unreadable an open stop item stays open and nothing new is raised', async () => {
    const r = itemsRig();
    r.world.limitStops = [stop];
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    r.world.limitsUnknown = true;
    r.world.limitStops = [];
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    expect(r.raised).toHaveLength(1);
  });
});

describe('the words of the stop item', () => {
  test('title at most 50 signs, and the notice checker accepts it for the default and a raised limit', () => {
    for (const limit of [24, 480]) {
      const facts = { task: 'F12', limit, lead: 'fy-lead' };
      expect(limitItemTitle('F12').length).toBeLessThanOrEqual(50);
      checkNoticeWords({ title: limitItemTitle('F12'), why: limitItemWhy(facts), context: limitItemContext(facts) });
      expect(limitItemWhy(facts)).toContain(`${String(limit)} wakes`);
    }
  });
});
