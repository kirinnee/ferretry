import { describe, expect, test } from 'bun:test';
import { StopSchema, type StopInput } from '../../contract/stops.ts';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import type { ListedNoticesStore } from '../../daemon/lib/machine-notices.ts';
import { StopLadderService } from '../../daemon/lib/stop-ladder-service.ts';
import { parseStopsMemory } from '../../daemon/lib/stop-points.ts';
import { wardenAsks } from '../support/asks.ts';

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

const stopOf = (key: string): StopInput =>
  StopSchema.parse({
    key,
    kind: 'stopped',
    by: 'warden',
    at: new Date(T0).toISOString(),
    ferrets: [{ id: 'worker', name: 'worker' }],
    sentence: `worker was stuck (${key}).`,
    canDo: ['start it again'],
  });

/** The ladder over the REAL agenda: the item is raised and read back under the one ref the Warden raises it under. */
function rig() {
  const { asks, store } = wardenAsks();
  const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
  const notices = agenda.machineNotices(listed());
  const state = { memory: undefined as unknown, now: T0 };
  const service = new StopLadderService({
    fleet: async () => [],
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
          howToResolve: 'Mark as done.',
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
});
