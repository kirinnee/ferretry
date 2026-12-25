import { describe, expect, test } from 'bun:test';
import { StopSchema, type StopInput } from '../../contract/stops.ts';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import type { ListedNoticesStore } from '../../daemon/lib/machine-notices.ts';
import { StopLadderService } from '../../daemon/lib/stop-ladder-service.ts';
import { parseStopsMemory } from '../../daemon/lib/stop-points.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { wardenAsks } from '../support/asks.ts';
import { session } from './sweep-harness.ts';

const MIN = 60_000;
const T0 = Date.parse('2026-12-24T20:00:00.000Z');
const ITEM = 'warden-stops';

const listed = (): ListedNoticesStore => {
  const members = new Map<string, readonly string[]>();
  return {
    read: async ref => new Set(members.get(ref) ?? []),
    write: async (ref, next) => void members.set(ref, next),
    forget: async ref => void members.delete(ref),
  };
};

const stopOf = (key: string, ferret = 'worker'): StopInput =>
  StopSchema.parse({
    key,
    kind: 'stopped',
    by: 'warden',
    at: new Date(T0).toISOString(),
    ferrets: [{ id: ferret, name: ferret }],
    sentence: `${ferret} was stuck (${key}).`,
    canDo: ['start it again'],
  });

/** The ladder over the REAL agenda: the item is raised and read back under the one ref the Warden raises it under. */
function rig() {
  const { asks, store } = wardenAsks();
  const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
  const notices = agenda.machineNotices(listed());
  const state = { memory: undefined as unknown, now: T0, fleet: [] as readonly WardenSessionView[] };
  const service = new StopLadderService({
    fleet: async () => state.fleet,
    ask: async () => undefined,
    mask: async text => text,
    ownerList: async stops => {
      if (stops.length === 0) {
        await notices.resolve(ITEM);
        return;
      }
      await notices.raiseOrUpdate(
        ITEM,
        {
          subject: stops.length === 1 ? 'A stop needs you' : `${String(stops.length)} stops need you`,
          why: stops[0]?.line ?? 'a stop needs you',
          context: stops.map(stop => `${String(stop.number)}. ${stop.line}`).join('\n'),
          howToResolve: 'Done.',
          needsOwner: true,
        },
        stops.map(stop => stop.key),
      );
    },
    ownerItem: async () => ({ raised: true, open: await agenda.raiseKeyOpen(ITEM) }),
    cardOpen: async () => false,
    plainItem: async () => undefined,
    emit: { acked: async () => undefined, needsOwner: async () => undefined },
    memory: {
      read: async () => state.memory,
      write: async memory => {
        state.memory = memory;
      },
    },
    journal: { record: () => undefined },
    nowMs: () => state.now,
  });
  const items = async () =>
    await findAll(asks, { in: 'machine', state: ['open', 'answered', 'dismissed', 'archived'] });
  return { service, state, store, items, agenda };
}

describe("the owner's one item over the real agenda", () => {
  test('is found under its own ref, and Mark as done answers its stops as the owner; a new stop makes a new item with one line', async () => {
    const r = rig();
    await r.service.report(stopOf('one'));
    r.state.now = T0 + 31 * MIN;
    await r.service.tick();
    expect(await r.agenda.raiseKeyOpen(ITEM)).toBe(true);
    const [item] = await r.items();
    expect(item?.state).toBe('open');
    // the owner closes it
    await r.store.view('agenda').close(item?.id as never, { reason: 'dismissed' }, { requestId: 'owner', by: 'host' });
    expect(await r.agenda.raiseKeyOpen(ITEM)).toBe(false);
    r.state.now = T0 + 32 * MIN;
    await r.service.tick();
    expect(parseStopsMemory(r.state.memory).points['one']).toMatchObject({
      state: 'acked',
      by: 'owner',
      words: 'you closed the item',
    });
    // a NEW stop is a new item with that stop's line only
    await r.service.report(stopOf('two'));
    r.state.now = T0 + 70 * MIN;
    await r.service.tick();
    const open = (await r.items()).filter(row => row.state === 'open');
    expect(open).toHaveLength(1);
    expect(open[0]?.title).toContain('A stop needs you');
    expect(JSON.stringify(open[0])).toContain('(two)');
    expect(JSON.stringify(open[0])).not.toContain('(one)');
  });

  const ferretAt = (id: string, status: 'running' | 'stopped'): WardenSessionView =>
    session({ id, status, mode: 'auto' });
  const lines = async (r: ReturnType<typeof rig>) =>
    JSON.stringify((await r.items()).filter(row => row.state === 'open'));

  test('a polite stop that is slow to land does not close its own point: running for a few looks, then stopped, still on the item', async () => {
    const r = rig();
    r.state.fleet = [ferretAt('bob', 'running')];
    await r.service.report(stopOf('one', 'bob'));
    for (const seconds of [10, 20, 30]) {
      r.state.now = T0 + seconds * 1000;
      await r.service.tick();
    }
    r.state.fleet = [ferretAt('bob', 'stopped')];
    r.state.now = T0 + 40_000;
    await r.service.tick();
    expect(await r.agenda.raiseKeyOpen(ITEM)).toBe(true);
    expect(parseStopsMemory(r.state.memory).points['one']).toMatchObject({ state: 'needs-owner', sawStopped: true });
  });
  test('the LAST waiting stop closing by itself (a limit that ended) closes the owner item too', async () => {
    const r = rig();
    await r.service.report(
      StopSchema.parse({
        key: 'limit',
        kind: 'paused',
        by: 'warden',
        at: new Date(T0).toISOString(),
        ferrets: [],
        subject: 'A loop',
        sentence: 'the loop stands still on a usage limit.',
        canDo: ['wait for the limit to end'],
      }),
    );
    r.state.now = T0 + MIN;
    await r.service.tick();
    expect(await r.agenda.raiseKeyOpen(ITEM)).toBe(true);
    await r.service.settle('limit', 'the limit ended');
    r.state.now = T0 + 2 * MIN;
    await r.service.tick();
    expect(await r.agenda.raiseKeyOpen(ITEM)).toBe(false);
    expect(parseStopsMemory(r.state.memory).points['limit']).toMatchObject({ state: 'settled' });
    expect(parseStopsMemory(r.state.memory).points['limit']?.listed).toBeUndefined();
  });
  test('a computer restart, one ferret without a lead, then fy resume: the line and the item go', async () => {
    const r = rig();
    r.state.fleet = [ferretAt('bob', 'stopped')];
    await r.service.report(stopOf('one', 'bob'));
    r.state.now = T0 + MIN;
    await r.service.tick();
    expect(await r.agenda.raiseKeyOpen(ITEM)).toBe(true);
    r.state.fleet = [ferretAt('bob', 'running')];
    await r.service.tick();
    expect(await r.agenda.raiseKeyOpen(ITEM)).toBe(true);
    await r.service.tick();
    expect(await r.agenda.raiseKeyOpen(ITEM)).toBe(false);
    expect(parseStopsMemory(r.state.memory).points['one']).toMatchObject({
      state: 'settled',
      settled: 'it runs again',
    });
  });
  test('two such ferrets, one resumed: only that line goes, the item stays with the other', async () => {
    const r = rig();
    r.state.fleet = [ferretAt('bob', 'stopped'), ferretAt('amy', 'stopped')];
    await r.service.report(stopOf('one', 'bob'));
    await r.service.report(stopOf('two', 'amy'));
    r.state.now = T0 + MIN;
    await r.service.tick();
    expect(await lines(r)).toContain('2 stops need you');
    r.state.fleet = [ferretAt('bob', 'running'), ferretAt('amy', 'stopped')];
    await r.service.tick();
    await r.service.tick();
    expect(await r.agenda.raiseKeyOpen(ITEM)).toBe(true);
    const now = await lines(r);
    expect(now).toContain('A stop needs you');
    expect(now).toContain('(two)');
    expect(now).not.toContain('(one)');
  });
});
