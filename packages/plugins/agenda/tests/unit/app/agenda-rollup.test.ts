import { describe, expect, it } from 'bun:test';
import {
  AgendaRollupStore as RollupStore,
  fetchAgendaRollup as fetchRollup,
  ROLLUP_MAX_PAGES,
} from '../../../app/lib/agenda-rollup.ts';
import type { DaemonConnection } from '../../../app/shell.ts';
import { callFromFetch, type TestFetch } from '../../support/app/call-from-fetch.ts';
import { daemonConnection } from '../../../app/shell.ts';
import { DaemonResponseError } from '../../../app/shell.ts';
import { agendaItem } from '../../support/app/agenda-inbox.tsx';

import { heldWorld } from '../../support/app/held-roll-up.ts';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';

/** The roll-up over a scripted fetcher, through the half's client. */
const fetchAgendaRollup = (connection: DaemonConnection, fetcher: TestFetch) =>
  fetchRollup(connection, callFromFetch(fetcher)).then(read => read.boards);
class AgendaRollupStore extends RollupStore {
  constructor(fetcher: TestFetch) {
    super(callFromFetch(fetcher));
  }
}

/** A store over one client directly (the held tests hand their own). */
class RollupStoreOver extends RollupStore {}

const daemon = daemonConnection({ daemonId: 'daemon-a' });
const other = daemonConnection({ daemonId: 'daemon-b' });

const reply = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const page = (ids: readonly string[], next?: string) => ({
  sessions: ids.map(sessionId => ({ sessionId, items: [agendaItem('A1')] })),
  ...(next === undefined ? {} : { next }),
});
const urls = (): { calls: string[]; fetcher: TestFetch } => {
  const calls: string[] = [];
  return {
    calls,
    fetcher: async input => {
      calls.push(String(input));
      return reply(page(['s']));
    },
  };
};

describe('fetchAgendaRollup', () => {
  it('reads every page, following `next` as `after`', async () => {
    const calls: string[] = [];
    const pages = [page(['a', 'b'], 'b'), page(['c'])];
    const boards = await fetchAgendaRollup(daemon, async (input, init) => {
      // The read asks for the channel that answers resolved records as headers.
      expect(new Headers(init.headers).get('x-fy-agenda-channel')).toBe('2');
      calls.push(String(input));
      return reply(pages.shift());
    });
    expect([...boards.keys()]).toEqual(['a', 'b', 'c']);
    expect(calls).toEqual([
      'https://daemon.test/v1/agenda/open?view=summary',
      'https://daemon.test/v1/agenda/open?view=summary&after=b',
    ]);
  });

  it('fails on a refusal, on a page that is not the contract and on a daemon that never stops', async () => {
    const refused = fetchAgendaRollup(daemon, async () => reply({}, 403));
    await expect(refused).rejects.toBeInstanceOf(DaemonResponseError);
    await expect(fetchAgendaRollup(daemon, async () => reply({ nope: true }))).rejects.toThrow();
    let spins = 0;
    const endless = fetchAgendaRollup(daemon, async () => {
      spins++;
      return reply(page(['s'], 's'));
    });
    await expect(endless).rejects.toBeInstanceOf(DaemonResponseError);
    expect(spins).toBe(ROLLUP_MAX_PAGES);
  });
});

describe('AgendaRollupStore', () => {
  it('holds a machine read to the end and says it is complete', async () => {
    const { fetcher } = urls();
    const store = new AgendaRollupStore(fetcher);
    let heard = 0;
    const off = store.subscribe(() => (heard += 1));
    expect(store.getSnapshot().complete.size).toBe(0);
    await store.read(daemon);
    const held = store.getSnapshot();
    expect(held.complete.has(daemon.daemonId)).toBe(true);
    expect([...(held.boards.get(daemon.daemonId)?.keys() ?? [])]).toEqual(['s']);
    expect(heard).toBe(1);
    off();
    await store.read(daemon);
    expect(heard).toBe(1);
  });

  it('shares one read among askers', async () => {
    const { calls, fetcher } = urls();
    const store = new AgendaRollupStore(fetcher);
    await Promise.all([store.read(daemon), store.read(daemon)]);
    expect(calls).toHaveLength(1);
  });

  it('keeps the last good read but stops calling it complete when a later read fails', async () => {
    let fail = false;
    const store = new AgendaRollupStore(async () => (fail ? reply({}, 500) : reply(page(['s']))));
    await store.read(daemon);
    fail = true;
    await store.read(daemon);
    const held = store.getSnapshot();
    expect(held.complete.has(daemon.daemonId)).toBe(false);
    expect(held.boards.get(daemon.daemonId)?.has('s')).toBe(true);
    await store.read(daemon);
    expect(store.getSnapshot()).toBe(held);
  });

  it('says a machine that never read is NOT complete, and says it could not be read (never "nothing there")', async () => {
    const store = new AgendaRollupStore(async () => reply({}, 500));
    expect(store.getSnapshot().failed.has(daemon.daemonId)).toBe(false);
    await store.read(daemon);
    const held = store.getSnapshot();
    expect(held.complete.has(daemon.daemonId)).toBe(false);
    expect(held.boards.has(daemon.daemonId)).toBe(false);
    expect(held.failed.has(daemon.daemonId)).toBe(true);
    // A second failure says the same thing: the snapshot holds still.
    await store.read(daemon);
    expect(store.getSnapshot()).toBe(held);
  });

  it('a read that lands after a failure clears it', async () => {
    let fail = true;
    const store = new AgendaRollupStore(async () => (fail ? reply({}, 500) : reply(page(['s']))));
    await store.read(daemon);
    fail = false;
    await store.read(daemon);
    expect(store.getSnapshot().failed.has(daemon.daemonId)).toBe(false);
    expect(store.getSnapshot().complete.has(daemon.daemonId)).toBe(true);
  });

  it('forgets a machine, and a read still in flight for it lands nowhere', async () => {
    const { fetcher } = urls();
    const store = new AgendaRollupStore(fetcher);
    await store.read(daemon);
    await store.read(other);
    store.clearDaemon(daemon.daemonId);
    expect(store.getSnapshot().boards.has(daemon.daemonId)).toBe(false);
    expect(store.getSnapshot().complete.has(daemon.daemonId)).toBe(false);
    expect(store.getSnapshot().boards.has(other.daemonId)).toBe(true);
    const unknown = store.getSnapshot();
    store.clearDaemon('nobody' as never);
    expect(store.getSnapshot()).toBe(unknown);

    const late = store.read(daemon);
    store.clearDaemon(daemon.daemonId);
    await late;
    expect(store.getSnapshot().boards.has(daemon.daemonId)).toBe(false);

    const failing = new AgendaRollupStore(async () => reply({}, 500));
    const pending = failing.read(daemon);
    failing.clearDaemon(daemon.daemonId);
    await pending;
    expect(failing.getSnapshot().complete.size).toBe(0);
  });
});

// ─── held on the device: drawn before the daemon answers, confirmed by a 304 ────────────────────────────────────────────

const settleMicrotasks = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

describe('the roll-up held on this device', () => {
  const one = { sessions: [{ sessionId: 's', items: [agendaItem('A1')] }] };
  const two = {
    '': { sessions: [{ sessionId: 'a', items: [agendaItem('A1')] }], next: 'a' },
    a: { sessions: [{ sessionId: 'b', items: [agendaItem('A2')] }] },
  };

  it('draws the held roll-up at once on a new page, before the daemon has said anything, and never calls it complete', async () => {
    const world = heldWorld({ '': one });
    await new RollupStoreOver(world.client()).read(daemon);

    world.daemon.hang = true;
    const reopened = new RollupStoreOver(world.client());
    void reopened.read(daemon);
    await settleMicrotasks();

    const snapshot = reopened.getSnapshot();
    expect([...(snapshot.held.get(daemon.daemonId)?.boards.keys() ?? [])]).toEqual(['s']);
    expect(snapshot.held.get(daemon.daemonId)?.savedAt).toBe(1_000);
    expect(snapshot.boards.has(daemon.daemonId)).toBe(false);
    expect(snapshot.complete.has(daemon.daemonId)).toBe(false);
  });

  it('a peek draws the held roll-up of a locked machine and asks the machine nothing', async () => {
    const world = heldWorld({ '': one });
    await new RollupStoreOver(world.client()).read(daemon);
    world.daemon.asked.length = 0;

    const locked = new RollupStoreOver(world.client());
    locked.peek(daemon, world.client());
    await settleMicrotasks();

    expect([...(locked.getSnapshot().held.get(daemon.daemonId)?.boards.keys() ?? [])]).toEqual(['s']);
    expect(locked.getSnapshot().complete.has(daemon.daemonId)).toBe(false);
    expect(world.daemon.asked).toEqual([]);
  });

  it('asks again with the tag it holds, and a 304 on every page replaces nothing and tells nobody', async () => {
    const world = heldWorld({ '': two[''], a: two.a });
    const first = new RollupStoreOver(world.client());
    await first.read(daemon);
    expect(world.daemon.asked.map(each => each.ifNoneMatch)).toEqual([undefined, undefined]);

    let heard = 0;
    first.subscribe(() => (heard += 1));
    const before = first.getSnapshot();
    await first.read(daemon);

    expect(world.daemon.asked.slice(2).map(each => each.ifNoneMatch !== undefined)).toEqual([true, true]);
    expect(first.getSnapshot()).toBe(before);
    expect(heard).toBe(0);
  });

  it('a new page whose live read is a 304 holds the live roll-up and retires the held rows', async () => {
    const world = heldWorld({ '': one });
    await new RollupStoreOver(world.client()).read(daemon);
    const reopened = new RollupStoreOver(world.client());
    await reopened.read(daemon);
    const snapshot = reopened.getSnapshot();
    expect(snapshot.complete.has(daemon.daemonId)).toBe(true);
    expect(snapshot.held.has(daemon.daemonId)).toBe(false);
    expect(world.daemon.asked.at(-1)?.ifNoneMatch).toBeDefined();
  });

  it('a live read that changed the roll-up replaces the held one', async () => {
    const world = heldWorld({ '': one });
    await new RollupStoreOver(world.client()).read(daemon);
    world.daemon.pages = { '': { sessions: [{ sessionId: 't', items: [agendaItem('A9')] }] } };
    const reopened = new RollupStoreOver(world.client());
    await reopened.read(daemon);
    expect([...(reopened.getSnapshot().boards.get(daemon.daemonId)?.keys() ?? [])]).toEqual(['t']);
    expect(reopened.getSnapshot().held.has(daemon.daemonId)).toBe(false);
  });

  it('draws nothing when a page of the held roll-up is missing, no longer parses, or the store was wiped', async () => {
    const world = heldWorld({ '': two[''], a: two.a });
    await new RollupStoreOver(world.client()).read(daemon);

    // The last page is gone (evicted): a part of a roll-up is never drawn as the whole.
    const keys = [...((world.store as unknown as { keys?: () => string[] }).keys?.() ?? [])];
    void keys;
    await world.store.drop(
      JSON.stringify([
        'GET /v1/agenda/open',
        [],
        [
          ['after', 'a'],
          ['view', 'summary'],
        ].sort(([x], [y]) => ((x ?? '') < (y ?? '') ? -1 : 1)),
        [['x-fy-agenda-channel', '2']],
      ]),
    );
    world.daemon.hang = true;
    const missing = new RollupStoreOver(world.client());
    void missing.read(daemon);
    await settleMicrotasks();
    expect(missing.getSnapshot().held.has(daemon.daemonId)).toBe(false);

    const wiped = heldWorld({ '': one });
    await new RollupStoreOver(wiped.client()).read(daemon);
    await wiped.store.wipe();
    wiped.daemon.hang = true;
    const after = new RollupStoreOver(wiped.client());
    void after.read(daemon);
    await settleMicrotasks();
    expect(after.getSnapshot().held.size).toBe(0);
  });

  it('holds nothing for a route the shell does not keep, and a held body that is not a page is not drawn', async () => {
    const world = heldWorld({ '': one });
    const refused = (): AgendaCall => ({ ...world.client(), keeps: () => false });
    await new RollupStoreOver(refused()).read(daemon);
    world.daemon.hang = true;
    const reopened = new RollupStoreOver(refused());
    void reopened.read(daemon);
    await settleMicrotasks();
    expect(reopened.getSnapshot().held.size).toBe(0);

    const key = JSON.stringify(['GET /v1/agenda/open', [], [['view', 'summary']], [['x-fy-agenda-channel', '2']]]);
    await world.store.put(key, { etag: '"x"', body: { sessions: 'not a list' } });
    const bad = new RollupStoreOver(world.client());
    void bad.read(daemon);
    await settleMicrotasks();
    expect(bad.getSnapshot().held.size).toBe(0);
  });

  it('draws nothing from a held roll-up that never ends, and a look that lands after the live read changes nothing', async () => {
    // A held page whose `next` names itself: a part of a roll-up that never reaches its last page is not the roll-up.
    const looping = heldWorld({ '': { sessions: [], next: 'a' }, a: { sessions: [], next: 'a' } });
    await new RollupStoreOver(looping.client()).read(daemon);
    looping.daemon.hang = true;
    const endless = new RollupStoreOver(looping.client());
    void endless.read(daemon);
    await settleMicrotasks();
    expect(endless.getSnapshot().held.size).toBe(0);

    // The device's store answers the look slowly: the live read lands first, and the late look is dropped.
    const slow = heldWorld({ '': one });
    await new RollupStoreOver(slow.client()).read(daemon);
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const get = slow.store.get.bind(slow.store);
    let looks = 0;
    slow.store.get = async key => {
      looks += 1;
      if (looks === 1) await gate;
      return await get(key);
    };
    const late = new RollupStoreOver(slow.client());
    await late.read(daemon);
    expect(late.getSnapshot().complete.has(daemon.daemonId)).toBe(true);
    release();
    await settleMicrotasks();
    expect(late.getSnapshot().held.size).toBe(0);
  });

  it('forgetting a machine drops its held rows, and a look still in flight lands nowhere', async () => {
    const world = heldWorld({ '': one });
    await new RollupStoreOver(world.client()).read(daemon);
    world.daemon.hang = true;
    const reopened = new RollupStoreOver(world.client());
    void reopened.read(daemon);
    reopened.clearDaemon(daemon.daemonId);
    await settleMicrotasks();
    expect(reopened.getSnapshot().held.size).toBe(0);
  });
});
