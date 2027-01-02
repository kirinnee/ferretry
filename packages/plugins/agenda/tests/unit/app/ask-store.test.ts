import { describe, expect, it } from 'bun:test';
import { AGENDA_QUERY, ferretQuery, ME_QUERY } from '../../../app/lib/ask-find.ts';
import {
  ACTIVE_MS,
  EMPTY_LIST,
  FORGET_MS,
  MAX_PAGES,
  MAX_UNRETAINED_REFRESHED,
  AskStore,
} from '../../../app/lib/ask-store.ts';
import { daemonId } from '../../../app/lib/machine.ts';
import { askWorld, page, row } from '../../support/app/ask-world.ts';

const D = daemonId('daemon-a');
const OTHER = daemonId('daemon-b');
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};
const ids = (store: AskStore, query = AGENDA_QUERY, daemon = D): string[] =>
  store.list(daemon, query).rows.map(each => each.id);

describe('the first read', () => {
  it('starts empty and says so', () => {
    expect(new AskStore().list(D, AGENDA_QUERY)).toBe(EMPTY_LIST);
    expect(EMPTY_LIST.next).toBeUndefined();
    expect(MAX_PAGES).toBe(200);
  });

  it('reads ONE request and holds the page, complete when nothing is behind it', async () => {
    const world = askWorld({ '': page([row(1), row(2)]) });
    const store = new AskStore();
    let heard = 0;
    store.subscribe(() => (heard += 1));
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(world.daemon.asked).toHaveLength(1);
    expect(ids(store)).toEqual(['A1', 'A2']);
    expect(store.list(D, AGENDA_QUERY)).toMatchObject({
      next: null,
      complete: true,
      held: false,
      failed: false,
      reading: false,
    });
    expect(heard).toBeGreaterThan(0);
  });

  it('joins a second read that arrives while the first is in flight', async () => {
    const world = askWorld({ '': page([row(1)]) });
    const store = new AskStore();
    const client = world.client();
    await Promise.all([store.read(D, client, AGENDA_QUERY), store.read(D, client, AGENDA_QUERY)]);
    expect(world.daemon.asked).toHaveLength(1);
  });

  it('is not complete while a page waits behind the first, and carries the machine’s exact total', async () => {
    const world = askWorld({ '': page([row(1)], 'c2', { total: { n: 30, exact: true } } as never) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(store.list(D, AGENDA_QUERY)).toMatchObject({ next: 'c2', complete: false, total: 30 });
  });

  it('ignores a total that is only an estimate', async () => {
    const world = askWorld({ '': page([row(1)], null, { total: { n: 30, exact: false } } as never) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(store.list(D, AGENDA_QUERY).total).toBeUndefined();
  });

  it('keeps the last good rows and says the read failed', async () => {
    const world = askWorld({ '': page([row(1)]) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    world.daemon.refuse = 500;
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(ids(store)).toEqual(['A1']);
    expect(store.list(D, AGENDA_QUERY)).toMatchObject({ failed: true, reading: false });
  });
});

/** The world's client with every list request held until the test lets it go, in the order they left. */
const gated = (world: ReturnType<typeof askWorld>) => {
  const gates: (() => void)[] = [];
  const client = new Proxy(world.client(), {
    get: (target, name, self) => {
      const found = Reflect.get(target, name, self) as unknown;
      if (typeof found !== 'function' || (name !== 'call' && name !== 'conditional')) return found;
      return async (...given: unknown[]) => {
        await new Promise<void>(resolve => gates.push(resolve));
        return (found as (...all: unknown[]) => unknown).apply(target, given);
      };
    },
  });
  return { client, gates };
};

describe('when an answer left', () => {
  it('is the moment its read was sent, not the moment it answered', async () => {
    const world = askWorld({ '': page([row(1)]) });
    let clock = 1_000;
    const store = new AskStore(() => clock);
    const { client, gates } = gated(world);
    const reading = store.read(D, client, AGENDA_QUERY);
    await settle();
    clock = 9_000;
    gates[0]?.();
    await reading;
    expect(store.list(D, AGENDA_QUERY).readAt).toBe(1_000);
  });

  it('a change heard while the FIRST read is out is read once more after it; a page that only opened is not', async () => {
    const world = askWorld({ '': page([row(1)]) });
    const store = new AskStore();
    const { client, gates } = gated(world);
    store.retain(D, AGENDA_QUERY);
    void store.read(D, client, AGENDA_QUERY);
    await settle();
    const opening = store.refresh(D, client, false);
    const told = store.refresh(D, client);
    await settle();
    expect(gates).toHaveLength(1);
    gates[0]?.();
    await opening;
    await settle();
    expect(gates).toHaveLength(2);
    gates[1]?.();
    await told;
    expect(gates).toHaveLength(2);
    expect(ids(store)).toEqual(['A1']);
  });

  it('a reader that needs an answer of now joins a read that left late enough, and follows an older one with one more', async () => {
    const world = askWorld({ '': page([row(1)]) });
    let clock = 1_000;
    const store = new AskStore(() => clock);
    const { client, gates } = gated(world);
    void store.read(D, client, AGENDA_QUERY);
    await settle();
    const joined = store.read(D, client, AGENDA_QUERY, 1_000);
    clock = 5_000;
    // Also from a listener, at the very moment the older answer lands: that is when a page asks.
    let asked = false;
    store.subscribe(() => {
      if (asked || store.list(D, AGENDA_QUERY).readAt !== 1_000) return;
      asked = true;
      void store.read(D, client, AGENDA_QUERY, 4_000);
    });
    const follows = store.read(D, client, AGENDA_QUERY, 4_000);
    await settle();
    expect(gates).toHaveLength(1);
    gates[0]?.();
    await joined;
    await settle();
    expect(asked).toBe(true);
    expect(gates).toHaveLength(2);
    gates[1]?.();
    await follows;
    await settle();
    expect(gates).toHaveLength(2);
    expect(store.list(D, AGENDA_QUERY)).toMatchObject({ readAt: 5_000, reading: false, failed: false });
  });

  it('a change heard while only the device’s own copy is drawn is not lost', async () => {
    const world = askWorld({ '': page([row(1)]) });
    await new AskStore().read(D, world.client(), AGENDA_QUERY);
    const store = new AskStore();
    const { client, gates } = gated(world);
    store.retain(D, AGENDA_QUERY);
    void store.read(D, client, AGENDA_QUERY);
    await settle();
    expect(store.list(D, AGENDA_QUERY).held).toBe(true);
    // It does not hold up the other lists of the machine.
    await store.refresh(D, client);
    expect(gates).toHaveLength(1);
    gates[0]?.();
    await settle();
    expect(gates).toHaveLength(2);
    gates[1]?.();
    await settle();
    expect(store.list(D, AGENDA_QUERY)).toMatchObject({ held: false, reading: false });
  });

  it('an older read that lands after a newer one changes nothing, whether it answered or failed', async () => {
    const world = askWorld({ '': page([row(1)]) });
    let clock = 1_000;
    const store = new AskStore(() => clock);
    await store.read(D, world.client(), AGENDA_QUERY);
    for (const refuse of [undefined, 500]) {
      const { client, gates } = gated(world);
      clock += 1_000;
      const older = store.refresh(D, client);
      await settle();
      clock += 1_000;
      const newer = clock;
      await store.read(D, world.client(), AGENDA_QUERY);
      world.daemon.refuse = refuse;
      gates[0]?.();
      await older;
      world.daemon.refuse = undefined;
      expect(store.list(D, AGENDA_QUERY)).toMatchObject({ readAt: newer, failed: false, reading: false });
    }
  });
});

describe('the held page', () => {
  it('draws the held page at once, read-only, before the machine answers, then replaces it', async () => {
    const world = askWorld({ '': page([row(1), row(2)]) });
    await new AskStore().read(D, world.client(), AGENDA_QUERY);
    world.daemon.hang = true;
    const store = new AskStore();
    const reading = store.read(D, world.client(), AGENDA_QUERY);
    await settle();
    expect(ids(store)).toEqual(['A1', 'A2']);
    expect(store.list(D, AGENDA_QUERY)).toMatchObject({ held: true, complete: false, reading: true });
    expect(typeof store.list(D, AGENDA_QUERY).savedAt).toBe('number');
    void reading;
  });

  it('draws nothing from a held page once the machine has answered', async () => {
    const world = askWorld({ '': page([row(1)]) });
    await new AskStore().read(D, world.client(), AGENDA_QUERY);
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    await settle();
    expect(store.list(D, AGENDA_QUERY).held).toBe(false);
  });

  it('keeps a live list on a 304, changing nothing but when it was confirmed', async () => {
    const world = askWorld({ '': page([row(1)]) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    const before = store.list(D, AGENDA_QUERY);
    await store.read(D, world.client(), AGENDA_QUERY);
    const after = store.list(D, AGENDA_QUERY);
    expect(after).toEqual({ ...before, readAt: after.readAt });
    expect(after.rows).toBe(before.rows);
    expect(after.readAt).toBeGreaterThanOrEqual(before.readAt ?? Number.POSITIVE_INFINITY);
  });

  it('a 304 after an answer was given here and confirmed gives the item back: the machine says nothing changed, so it still holds it', async () => {
    const world = askWorld({ '': page([row(1), row(2)]) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(ids(store)).toEqual(['A1', 'A2']);
    // Put off here and confirmed (the optimistic hide), then brought back: no read in between, so the machine's list is the held one again.
    store.settle(D, 'A1');
    store.confirm(D, 'A1');
    expect(ids(store)).toEqual(['A2']);
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(world.daemon.asked.filter(each => each.route.startsWith('GET ')).length).toBeGreaterThan(1);
    expect(ids(store)).toEqual(['A1', 'A2']);
  });

  it('a read that left before an answer and lands after it never brings the item back; the next one says whether it is open', async () => {
    // A first read, a re-read, and both in the very millisecond of the answer.
    for (const how of ['read', 'refresh'] as const) {
      for (const later of [0, 5]) {
        let now = 1_000;
        const world = askWorld({ '': page([row(1), row(2)]) });
        const store = new AskStore(() => now);
        await store.read(D, world.client(), AGENDA_QUERY);
        // The answer of the machine as it was when it was asked, held on the way.
        const way = Promise.withResolvers<void>();
        const slow = askWorld({ '': page([row(1), row(2)]) });
        const client = slow.client();
        const late = {
          ...client,
          call: async (...asked: Parameters<typeof client.call>) => {
            const answer = await client.call(...asked);
            await way.promise;
            return answer;
          },
        } as typeof client;
        const out = how === 'read' ? store.read(D, late, AGENDA_QUERY) : store.refresh(D, late);
        now += later;
        store.settle(D, 'A1');
        store.confirm(D, 'A1');
        now += later;
        way.resolve();
        await out;
        expect(ids(store), `${how}, ${later} ms`).toEqual(['A2']);
        await store.refresh(D, world.client());
        expect(ids(store), 'asked again by its ferret').toEqual(['A1', 'A2']);
      }
    }
  });

  it('a 304 keeps an answer that is still on its way hidden (settled, not yet confirmed)', async () => {
    const world = askWorld({ '': page([row(1), row(2)]) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    store.settle(D, 'A1');
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(ids(store)).toEqual(['A2']);
  });

  it('a 304 keeps the pages already walked, and still gives the first-page item back', async () => {
    const world = askWorld({
      '': page([row(1), row(2)], 'c2'),
      c2: page([row(3)], null),
    });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    await store.more(D, world.client(), AGENDA_QUERY);
    expect(ids(store)).toEqual(['A1', 'A2', 'A3']);
    store.settle(D, 'A1');
    store.confirm(D, 'A1');
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(ids(store)).toEqual(['A1', 'A2', 'A3']);
  });

  it('a refresh, then an answer here and its confirm, then a 304: the item is given back', async () => {
    const world = askWorld({ '': page([row(1), row(2)]) });
    const store = new AskStore();
    const client = world.client();
    store.retain(D, AGENDA_QUERY);
    await store.read(D, client, AGENDA_QUERY);
    await store.refresh(D, client);
    store.settle(D, 'A1');
    store.confirm(D, 'A1');
    expect(ids(store)).toEqual(['A2']);
    await store.read(D, client, AGENDA_QUERY);
    expect(ids(store)).toEqual(['A1', 'A2']);
  });

  it('two lists of the same machine both give the item back after an answer here, its confirm and a 304 each', async () => {
    const world = askWorld({ '': page([row(1), row(2)]) });
    const store = new AskStore();
    const client = world.client();
    await store.read(D, client, AGENDA_QUERY);
    await store.read(D, client, ME_QUERY);
    store.settle(D, 'A1');
    store.confirm(D, 'A1');
    expect(ids(store, AGENDA_QUERY)).toEqual(['A2']);
    expect(ids(store, ME_QUERY)).toEqual(['A2']);
    await store.read(D, client, AGENDA_QUERY);
    await store.read(D, client, ME_QUERY);
    expect(ids(store, AGENDA_QUERY)).toEqual(['A1', 'A2']);
    expect(ids(store, ME_QUERY)).toEqual(['A1', 'A2']);
  });

  it('after a reset read, a later answer here + confirm + 304 stands for the NEW page only', async () => {
    const world = askWorld({ '': page([row(1), row(2)], null, { reset: true } as never) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(ids(store)).toEqual(['A1', 'A2']);
    store.settle(D, 'A1');
    store.confirm(D, 'A1');
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(ids(store)).toEqual(['A1', 'A2']);
  });

  it('an item on page two put off here and brought back is there again after refresh() (it reads every page)', async () => {
    const world = askWorld({ '': page([row(1), row(2)], 'c2'), c2: page([row(3)], null) });
    const store = new AskStore();
    const client = world.client();
    store.retain(D, AGENDA_QUERY);
    await store.read(D, client, AGENDA_QUERY);
    await store.more(D, client, AGENDA_QUERY);
    expect(ids(store)).toEqual(['A1', 'A2', 'A3']);
    store.settle(D, 'A3');
    store.confirm(D, 'A3');
    expect(ids(store)).toEqual(['A1', 'A2']);
    await store.refresh(D, client);
    expect(ids(store)).toEqual(['A1', 'A2', 'A3']);
  });

  it('reads again from page one when the machine says reset', async () => {
    const world = askWorld({ '': page([row(1)], null, { reset: true } as never) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(world.daemon.asked).toHaveLength(2);
    expect(ids(store)).toEqual(['A1']);
    expect(store.list(D, AGENDA_QUERY).complete).toBe(true);
  });
});

describe('later pages', () => {
  const two = () =>
    askWorld({
      '': page([row(1), row(2)], 'c2'),
      c2: page([row(2), row(3)], 'c3'),
      c3: page([row(4)], null, { total: { n: 4, exact: true } } as never),
    });

  it('adds a page on demand, without repeating a row, until the end', async () => {
    const world = two();
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(await store.more(D, world.client(), AGENDA_QUERY)).toBe(true);
    expect(ids(store)).toEqual(['A1', 'A2', 'A3']);
    expect(await store.more(D, world.client(), AGENDA_QUERY)).toBe(true);
    expect(store.list(D, AGENDA_QUERY)).toMatchObject({ complete: true, next: null, total: 4 });
    expect(await store.more(D, world.client(), AGENDA_QUERY)).toBe(false);
  });

  it('adds nothing to a held list or while a read is in flight', async () => {
    const world = two();
    const store = new AskStore();
    expect(await store.more(D, world.client(), AGENDA_QUERY)).toBe(false);
    const reading = store.read(D, world.client(), AGENDA_QUERY);
    expect(await store.more(D, world.client(), AGENDA_QUERY)).toBe(false);
    await reading;
  });

  it('says a page failed and keeps what it had', async () => {
    const world = askWorld({ '': page([row(1)], 'gone') });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    expect(await store.more(D, world.client(), AGENDA_QUERY)).toBe(false);
    expect(ids(store)).toEqual(['A1']);
    expect(store.list(D, AGENDA_QUERY).failed).toBe(true);
  });

  it('walks a bounded number of pages and stops at the end', async () => {
    const world = two();
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    await store.walk(D, world.client(), AGENDA_QUERY, 1);
    expect(ids(store)).toEqual(['A1', 'A2', 'A3']);
    await store.walk(D, world.client(), AGENDA_QUERY, 10);
    expect(store.list(D, AGENDA_QUERY).complete).toBe(true);
    await store.walk(D, world.client(), AGENDA_QUERY, 10);
    expect(world.daemon.asked).toHaveLength(3);
  });

  it('stops a walk when a page fails', async () => {
    const world = askWorld({ '': page([row(1)], 'gone') });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    await store.walk(D, world.client(), AGENDA_QUERY, 5);
    expect(world.daemon.asked).toHaveLength(2);
  });

  it('stops a walk when the daemon keeps saying the same next', async () => {
    const world = askWorld({ '': page([row(1)], 'c2'), c2: page([row(2)], 'c2') });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    await store.walk(D, world.client(), AGENDA_QUERY, 5);
    expect(world.daemon.asked).toHaveLength(2);
  });
});

describe('refreshing', () => {
  it('reads every list again as deep as it was and swaps it in once', async () => {
    const world = askWorld({ '': page([row(1)], 'c2'), c2: page([row(2)], null) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    await store.more(D, world.client(), AGENDA_QUERY);
    world.daemon.pages[''] = page([row(1), row(5)], 'c2');
    await store.refresh(D, world.client());
    expect(ids(store)).toEqual(['A1', 'A5', 'A2']);
    expect(store.list(D, AGENDA_QUERY)).toMatchObject({ complete: true, failed: false });
  });

  it('stops a re-read at a cursor that does not advance, and keeps a total', async () => {
    const world = askWorld({
      '': page([row(1)], 'c2'),
      c2: page([row(2)], 'c3', { total: { n: 9, exact: true } } as never),
      c3: page([row(3)], null),
    });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    await store.more(D, world.client(), AGENDA_QUERY);
    await store.more(D, world.client(), AGENDA_QUERY);
    world.daemon.pages.c3 = page([row(3)], 'c3');
    await store.refresh(D, world.client());
    expect(store.list(D, AGENDA_QUERY)).toMatchObject({ total: 9, next: 'c3' });
    expect(ids(store)).toEqual(['A1', 'A2']);
  });

  it('leaves a list that was never read live, or only held, alone', async () => {
    const world = askWorld({ '': page([row(1)]) });
    await new AskStore().read(D, world.client(), AGENDA_QUERY);
    world.daemon.hang = true;
    const store = new AskStore();
    void store.read(D, world.client(), AGENDA_QUERY);
    await settle();
    const asked = world.daemon.asked.length;
    await store.refresh(D, world.client());
    expect(world.daemon.asked).toHaveLength(asked);
  });

  it('keeps the list and says it failed when a refresh fails', async () => {
    const world = askWorld({ '': page([row(1)]) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    world.daemon.refuse = 500;
    await store.refresh(D, world.client());
    expect(ids(store)).toEqual(['A1']);
    expect(store.list(D, AGENDA_QUERY).failed).toBe(true);
  });
});

describe('bounded lists', () => {
  const ferrets = (n: number) => Array.from({ length: n }, (_, i) => ferretQuery(`f${i}`));
  const clock = () => {
    const time = { at: 1_000 };
    return { time, now: () => time.at };
  };

  it('a change re-reads the lists a screen shows and only the few used a moment ago, never every list ever opened', async () => {
    const world = askWorld({ '': page([row(1)]) });
    const { now } = clock();
    const store = new AskStore(now);
    // The owner opens 30 ferrets’ panels in a session; each panel unmounts.
    for (const query of ferrets(30)) {
      const release = store.retain(D, query);
      await store.read(D, world.client(), query);
      release();
    }
    const shown = store.retain(D, AGENDA_QUERY);
    await store.read(D, world.client(), AGENDA_QUERY);
    const before = world.daemon.asked.length;
    await store.refresh(D, world.client());
    // One screen’s list and at most the few most recently used others, not 31 reads.
    expect(world.daemon.asked.length - before).toBe(1 + MAX_UNRETAINED_REFRESHED);
    shown();
  });

  it('stops re-reading a list a moment after its screen is gone, and forgets it after a while', async () => {
    const world = askWorld({ '': page([row(1)]) });
    const { time, now } = clock();
    const store = new AskStore(now);
    const release = store.retain(D, AGENDA_QUERY);
    await store.read(D, world.client(), AGENDA_QUERY);
    release();
    release();
    const asked = () => world.daemon.asked.length;
    let before = asked();
    await store.refresh(D, world.client());
    expect(asked() - before).toBe(1);
    time.at += ACTIVE_MS + 1;
    before = asked();
    await store.refresh(D, world.client());
    expect(asked() - before).toBe(0);
    expect(ids(store)).toEqual(['A1']);
    time.at += FORGET_MS;
    await store.refresh(D, world.client());
    expect(store.list(D, AGENDA_QUERY)).toBe(EMPTY_LIST);
  });

  it('keeps a list while any of two screens still shows it, and notifies when it forgets one', async () => {
    const world = askWorld({ '': page([row(1)]) });
    const { time, now } = clock();
    const store = new AskStore(now);
    const first = store.retain(D, AGENDA_QUERY);
    const second = store.retain(D, AGENDA_QUERY);
    await store.read(D, world.client(), AGENDA_QUERY);
    time.at += FORGET_MS * 2;
    first();
    expect(ids(store)).toEqual(['A1']);
    let heard = 0;
    store.subscribe(() => (heard += 1));
    second();
    // Just released: held a while, not forgotten at once.
    expect(ids(store)).toEqual(['A1']);
    time.at += FORGET_MS + 1;
    await store.refresh(D, world.client());
    expect(store.list(D, AGENDA_QUERY)).toBe(EMPTY_LIST);
    expect(heard).toBeGreaterThan(0);
  });
});

describe('an answer given here', () => {
  it('hides the ask from every list of the machine at once, and not from another machine', async () => {
    const world = askWorld({ '': page([row(1), row(2)]) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    await store.read(OTHER, world.client(), AGENDA_QUERY);
    store.settle(D, 'A1');
    expect(ids(store)).toEqual(['A2']);
    expect(ids(store, AGENDA_QUERY, OTHER)).toEqual(['A1', 'A2']);
    store.settle(D, 'A9');
    expect(ids(store)).toEqual(['A2']);
  });

  it('keeps a settled ask out of a later page until the machine confirms', async () => {
    const world = askWorld({ '': page([row(1)], 'c2'), c2: page([row(2), row(3)]) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    store.settle(D, 'A2');
    await store.more(D, world.client(), AGENDA_QUERY);
    expect(ids(store)).toEqual(['A1', 'A3']);
    store.confirm(D, 'A2');
    store.confirm(OTHER, 'A2');
    await store.read(D, world.client(), ME_QUERY).catch(() => undefined);
  });

  it('shows a refused ask again, first, where it is missing, and not twice', async () => {
    const world = askWorld({ '': page([row(1), row(2)]) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    store.settle(D, 'A1');
    store.restore(D, 'A1', row(1));
    expect(ids(store)).toEqual(['A1', 'A2']);
    store.restore(D, 'A1', row(1));
    store.restore(OTHER, 'A1', row(1));
    expect(ids(store)).toEqual(['A1', 'A2']);
  });
});

describe('forgetting a machine', () => {
  it('drops its lists and lets a read still in flight land nowhere', async () => {
    const world = askWorld({ '': page([row(1)]) });
    const store = new AskStore();
    let heard = 0;
    store.subscribe(() => (heard += 1));
    const reading = store.read(D, world.client(), AGENDA_QUERY);
    store.clearDaemon(D);
    await reading;
    expect(store.list(D, AGENDA_QUERY)).toBe(EMPTY_LIST);
    const before = heard;
    store.clearDaemon(OTHER);
    expect(heard).toBe(before);
  });

  it('lands a failed or later page of a forgotten machine nowhere either', async () => {
    const world = askWorld({ '': page([row(1)], 'c2'), c2: page([row(2)]) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    const more = store.more(D, world.client(), AGENDA_QUERY);
    store.clearDaemon(D);
    await more;
    expect(store.list(D, AGENDA_QUERY)).toBe(EMPTY_LIST);
    world.daemon.refuse = 500;
    const failing = store.read(D, world.client(), AGENDA_QUERY);
    store.clearDaemon(D);
    await failing;
    expect(store.list(D, AGENDA_QUERY)).toBe(EMPTY_LIST);
  });

  it('lands a refresh and a reset re-read of a forgotten machine nowhere', async () => {
    const world = askWorld({ '': page([row(1)]) });
    const store = new AskStore();
    await store.read(D, world.client(), AGENDA_QUERY);
    const refreshing = store.refresh(D, world.client());
    store.clearDaemon(D);
    await refreshing;
    expect(store.list(D, AGENDA_QUERY)).toBe(EMPTY_LIST);
    world.daemon.pages[''] = page([row(1)], null, { reset: true } as never);
    const reset = store.read(D, world.client(), AGENDA_QUERY);
    store.clearDaemon(D);
    await reset;
    expect(store.list(D, AGENDA_QUERY)).toBe(EMPTY_LIST);
  });
});
