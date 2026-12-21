import { describe, expect, test } from 'bun:test';
import { RegistryFindAnswerSchema, type RegistryFindQuery, RegistryFindQuerySchema } from '../../../contract/find.ts';
import { decodeFindCursor, encodeFindCursor } from '../../../daemon/lib/find/cursor.ts';
import type { FindSearch } from '../../../daemon/lib/find/port.ts';
import type { FindListSource } from '../../../daemon/lib/find/read-list.ts';
import {
  FIND_LATE_AFTER_MS,
  FIND_OWN_WAIT_MS,
  FindCursorRefused,
  type FindOwnLists,
  RegistryFindService,
} from '../../../daemon/lib/find/service.ts';
import { handTimers, memoryIndex } from '../../support/find-index.ts';

const MINE = `cat_${'M'.repeat(22)}`;
const settled = async (): Promise<void> => {
  for (let round = 0; round < 40; round += 1) await new Promise(resolve => setImmediate(resolve));
};
const ask = (query: Record<string, string> = {}): RegistryFindQuery => RegistryFindQuerySchema.parse(query);
const entry = (key: string, version?: string) => ({
  key,
  kind: 'mcp' as const,
  name: key,
  ...(version === undefined ? {} : { version }),
});
const list = (
  id: string,
  type: FindListSource['type'],
  entries: () => readonly ReturnType<typeof entry>[],
  publisher?: string,
): FindListSource => ({
  id,
  name: id,
  type,
  ...(publisher === undefined ? {} : { publisher }),
  page: async () => ({ entries: entries() }),
});
const PUBLISHER = `fy_daemon_${'D'.repeat(43)}`;
const ITEM = `itm_${'C'.repeat(22)}`;

function rig() {
  const { index, store } = memoryIndex();
  const timers = handTimers();
  const world = {
    clock: Date.parse('2026-12-19T20:00:00Z'),
    mine: [entry('notes', '2')],
    installed: [] as FindOwnLists['installed'][number][],
    lists: [] as FindListSource[],
    ownReads: 0,
    ownWaits: Promise.resolve() as Promise<unknown>,
    ownFails: false,
    sources: undefined as FindListSource[] | undefined,
  };
  const service = new RegistryFindService({
    index,
    own: async () => {
      world.ownReads += 1;
      await world.ownWaits;
      if (world.ownFails) throw new Error('damaged');
      return { sources: world.sources ?? [list(MINE, 'yours', () => world.mine)], installed: world.installed };
    },
    installed: async () => world.installed,
    lists: () => world.lists,
    now: () => world.clock,
    after: timers.after,
  });
  const names = async (query: Record<string, string> = {}, includeYours = true) =>
    (await service.search(ask(query), includeYours)).items.map(item => item.name);
  return { service, world, timers, store, names };
}

describe('a search', () => {
  test('answers a schema-true page over your own lists and the public ones', async () => {
    const { service, world } = rig();
    world.lists = [list('mcp-registry', 'public', () => [entry('pdf', '1.1'), entry('sql')])];
    world.installed = [{ match: 'public:mcp-registry/pdf', version: '1.0' }];
    await service.refresh();
    const answer = await service.search(ask(), true);
    expect(RegistryFindAnswerSchema.parse(answer)).toEqual(answer);
    expect(answer.indexing).toBe(false);
    expect(answer.items.map(({ name, signed, installed, update }) => ({ name, signed, installed, update }))).toEqual([
      { name: 'pdf', signed: false, installed: true, update: true },
      { name: 'notes', signed: true, installed: false, update: false },
      { name: 'sql', signed: false, installed: false, update: false },
    ]);
    expect(answer.lists.map(each => [each.id, each.state])).toEqual([
      [MINE, 'ready'],
      ['mcp-registry', 'ready'],
    ]);
  });

  test('says an update only when the list offers a newer version', async () => {
    const { service, world } = rig();
    world.installed = [{ match: `registry:${MINE}/notes`, version: '2' }];
    await service.refresh();
    expect((await service.search(ask(), true)).items[0]).toMatchObject({ installed: true, update: false });
  });

  test('leaves your own registries out entirely for a caller who may not read them', async () => {
    const { service, names } = rig();
    await service.refresh();
    expect(await names({}, false)).toEqual([]);
    expect((await service.search(ask(), false)).lists).toEqual([]);
  });

  test('cleans what is typed the way it cleans names', async () => {
    const { service, names } = rig();
    await service.refresh();
    expect(await names({ q: '  NO\u200BTES  ' })).toEqual(['notes']);
    expect(await names({ q: '\u200B' })).toEqual(['notes']);
    expect(await names({ q: 'x', kind: 'mcp', list: MINE, installed: 'true' })).toEqual([]);
  });

  test('pages with a cursor only the same search may use', async () => {
    const { service, world, names } = rig();
    world.mine = [entry('a'), entry('b'), entry('c')];
    await service.refresh();
    const first = await service.search(ask({ limit: '2' }), true);
    expect(first.items.map(item => item.name)).toEqual(['a', 'b']);
    const cursor = first.next as string;
    expect(await names({ limit: '2', cursor })).toEqual(['c']);
    const bads: Record<string, string>[] = [{ cursor, q: 'a' }, { cursor: 'nonsense' }];
    for (const bad of bads) await expect(service.search(ask(bad), true)).rejects.toThrow(FindCursorRefused);
  });

  test('refuses a cursor from before the index was built again', async () => {
    const first = rig();
    first.world.mine = [entry('a'), entry('b')];
    await first.service.refresh();
    const { next } = await first.service.search(ask({ limit: '1' }), true);
    const second = rig();
    await expect(second.service.search(ask({ limit: '1', cursor: next as string }), true)).rejects.toThrow(
      FindCursorRefused,
    );
  });

  test('never serves a row the answer’s schema refuses', async () => {
    const { service, store, names } = rig();
    await service.refresh();
    const generation = store.begin({ id: 'x', name: 'x', type: 'public' });
    store.add('x', generation, [{ key: 'k', kind: 'mcp', name: 'two\nlines', screens: false, match: 'public:k' }]);
    store.commit('x', generation, '2026-12-19T20:00:00Z');
    expect(await names()).toEqual(['notes']);
  });
});

describe('one row', () => {
  const idOf = async (service: RegistryFindService, name: string): Promise<string> =>
    (await service.search(ask({ q: name }), true)).items[0]?.id as string;

  test('opens a registry’s item by its reference and a public one by list and key', async () => {
    const { service, world } = rig();
    world.installed = [ITEM, `itm_${'E'.repeat(22)}`].map(key => ({
      match: `registry:cat_${'T'.repeat(22)}/${key}`,
      version: '4',
    }));
    world.lists = [
      list('mcp-registry', 'public', () => [entry('pdf')]),
      list(
        `cat_${'T'.repeat(22)}`,
        'joined',
        () => [entry(ITEM, '4'), { ...entry(`itm_${'E'.repeat(22)}`), name: 'plain' }],
        PUBLISHER,
      ),
    ];
    await service.refresh();
    expect((await service.open(await idOf(service, 'pdf'), true))?.open).toEqual({
      sheet: 'public-item',
      list: 'mcp-registry',
      key: 'pdf',
    });
    const shared = { sheet: 'shared-item', publisher: PUBLISHER, registryId: `cat_${'T'.repeat(22)}` } as const;
    expect((await service.open(await idOf(service, ITEM), true))?.open).toEqual({
      ...shared,
      itemId: ITEM,
      version: 4,
    });
    expect((await service.open(await idOf(service, 'plain'), true))?.open).toEqual({
      ...shared,
      itemId: `itm_${'E'.repeat(22)}`,
    });
  });

  test('has nothing to open when its reference is not whole', async () => {
    const { service } = rig();
    await service.refresh();
    // The rig's own list carries no publisher.
    const found = await service.open(await idOf(service, 'notes'), true);
    expect(found?.item.name).toBe('notes');
    expect(found && 'open' in found).toBe(false);
  });

  test('is not there when unknown, when yours and unreadable to the caller, or when its row is refused', async () => {
    const { service, store } = rig();
    await service.refresh();
    const mine = await idOf(service, 'notes');
    expect(await service.open(`fit_${'z'.repeat(22)}`, true)).toBeUndefined();
    expect(await service.open(mine, false)).toBeUndefined();
    const generation = store.begin({ id: 'x', name: 'x', type: 'public' });
    store.add('x', generation, [{ key: 'k', kind: 'mcp', name: 'two\nlines', screens: false, match: 'public:k' }]);
    store.commit('x', generation, '2026-12-19T20:00:00Z');
    const bad = store.search({ q: 'two', installedOnly: false, includeYours: true, limit: 1 });
    if (bad.stale) throw new Error('stale');
    expect(await service.open(bad.hits[0]?.id as string, true)).toBeUndefined();
  });
});

describe('a slow list', () => {
  test('holds up neither a search nor another list, and is asked once at a time', async () => {
    const { service, world, names } = rig();
    let asked = 0;
    let release: () => void = () => undefined;
    world.lists = [
      {
        id: 'slow',
        name: 'Slow',
        type: 'public',
        page: async () => {
          asked += 1;
          await new Promise<void>(resolve => {
            release = resolve;
          });
          return { entries: [entry('late-one')] };
        },
      },
      list('quick', 'public', () => [entry('quick-one')]),
    ];
    // The first search starts the first read of every list, and does not wait for any public one.
    const before = await service.search(ask(), true);
    expect(before.lists.find(each => each.id === MINE)).toBeDefined();
    await settled();
    expect(await names()).toEqual(['notes', 'quick-one']);
    const during = await service.search(ask(), true);
    expect(during.lists.find(each => each.id === 'slow')).toMatchObject({
      state: 'late',
      note: 'It is being read for the first time.',
    });
    const again = service.refresh();
    await settled();
    expect(asked).toBe(1);
    release();
    await again;
    expect(await names()).toEqual(['late-one', 'notes', 'quick-one']);
  });

  test('is called late when its last read is old, and failed when it did not work', async () => {
    const { service, world } = rig();
    let broken = false;
    world.lists = [
      {
        id: 'mcp-registry',
        name: 'MCP Registry',
        type: 'public',
        page: async () => {
          if (broken) throw new Error('no');
          return { entries: [] };
        },
      },
    ];
    await service.refresh();
    const state = async () => (await service.search(ask(), true)).lists.map(each => each.state);
    world.clock += FIND_LATE_AFTER_MS + 1;
    // Your own lists are never late: they are read when they change.
    expect(await state()).toEqual(['ready', 'late']);
    broken = true;
    await service.refresh();
    expect(await state()).toEqual(['ready', 'failed']);
  });

  test('gains and loses its rows as its plugin is turned on and off', async () => {
    const { service, world, names } = rig();
    await service.refresh();
    world.lists = [list('extra', 'public', () => [entry('other')])];
    await names();
    await settled();
    expect(await names()).toEqual(['notes', 'other']);
    world.lists = [];
    await names();
    await settled();
    expect(await names()).toEqual(['notes']);
  });
});

describe('your own items', () => {
  test('are read again after a change, and only then', async () => {
    const { service, world, names } = rig();
    expect(await names()).toEqual(['notes']);
    await settled();
    const reads = world.ownReads;
    await names();
    expect(world.ownReads).toBe(reads);
    world.mine = [entry('notes'), entry('pdf')];
    service.changed();
    expect(await names()).toEqual(['notes', 'pdf']);
  });

  test('are waited for only briefly, and a search during a pass shares it', async () => {
    const { service, world, names, timers } = rig();
    await service.refresh();
    await settled();
    let release: () => void = () => undefined;
    world.ownWaits = new Promise<void>(resolve => {
      release = resolve;
    });
    world.mine = [entry('pdf')];
    service.changed();
    const reads = world.ownReads;
    const waiting = names();
    await settled();
    timers.fire(FIND_OWN_WAIT_MS);
    expect(await waiting).toEqual(['notes']);
    // Changed again while that pass still runs: one more pass follows it.
    service.changed();
    const next = names();
    release();
    expect(await next).toEqual(['pdf']);
    expect(world.ownReads).toBe(reads + 2);
  });

  test('keep their older copy, and are owed again, when they cannot be read', async () => {
    const { service, world, names } = rig();
    await service.refresh();
    await settled();
    world.ownFails = true;
    service.changed();
    expect(await names()).toEqual(['notes']);
    world.ownFails = false;
    world.mine = [entry('pdf')];
    expect(await names()).toEqual(['pdf']);
  });

  test('are read into a new index after the file was damaged', async () => {
    const { service, names } = rig();
    await service.rebuilt();
    expect(await names()).toEqual(['notes']);
  });
});

describe('the cursor', () => {
  const search: FindSearch = { q: 'é', installedOnly: false, includeYours: true, limit: 5 };
  const at = { epoch: 'e', group: 1, tier: 2, sort: 'ünicode', id: `fit_${'x'.repeat(22)}` };

  test('carries the position back to the search that made it', () => {
    expect(decodeFindCursor(search, encodeFindCursor(search, at))).toEqual(at);
  });

  test('is nothing when it was not issued here', () => {
    const forged = (value: unknown) => btoa(JSON.stringify(value));
    const made = JSON.parse(atob(encodeFindCursor(search, { ...at, sort: 'a' }))) as unknown[];
    for (const bad of [
      '!!!',
      forged({}),
      forged([0]),
      ...[1, 2, 3, 4, 5].map(field => forged(made.map((value, index) => (index === field ? null : value)))),
    ])
      expect(decodeFindCursor(search, bad)).toBeUndefined();
  });
});

describe('review regressions', () => {
  test('fleet-only search and lookup never wait for private reads or inherit their readiness', async () => {
    const { service, world, timers, store } = rig();
    await service.refresh();
    const before = await service.search(ask(), true);
    const privateId = before.items[0]?.id as string;
    let signal: AbortSignal | undefined;
    world.sources = [
      {
        id: MINE,
        name: 'Hidden',
        type: 'yours',
        page: async (_cursor, given) => {
          signal = given;
          return await new Promise(() => undefined);
        },
      },
    ];
    world.lists = [list('visible', 'public', () => [entry('public-one')])];
    const refreshing = service.refresh();
    await settled();
    const pending = timers.pending();
    const answer = await service.search(ask(), false);
    expect(answer.items.map(item => item.name)).toEqual(['public-one']);
    expect(answer.lists.map(each => each.id)).toEqual(['visible']);
    expect(answer.indexing).toBe(false);
    expect(await service.open(privateId, false)).toBeUndefined();
    expect(store.row(privateId, false)).toBeUndefined();
    expect(timers.pending()).toBe(pending);
    await service.close();
    await refreshing;
    expect(signal?.aborted).toBe(true);
    expect(timers.pending()).toBe(0);
  });

  test('a public hook identity cannot replace an own list with the same id', async () => {
    const { service, world } = rig();
    world.lists = [{ ...list(MINE, 'public', () => [entry('hook')]), source: `hook:${MINE}` }];
    await service.refresh();
    const all = await service.search(ask(), true);
    expect(all.items.map(item => [item.name, item.signed])).toEqual([
      ['hook', false],
      ['notes', true],
    ]);
    expect((await service.search(ask(), false)).items.map(item => item.name)).toEqual(['hook']);
    expect(new Set(all.items.map(item => item.id)).size).toBe(2);
  });

  test('one admission limit governs reads, retention and writes, with public chips independent of private ones', async () => {
    const { service, world } = rig();
    let read = 0;
    world.sources = Array.from({ length: 130 }, (_, n) => ({
      id: `private-${n}`,
      name: `Private ${n}`,
      type: 'yours' as const,
      page: async () => {
        read += 1;
        return { entries: [entry(`private-${n}`)] };
      },
    }));
    world.lists = [list('visible', 'public', () => [entry('public')])];
    await service.refresh();
    expect(read).toBe(127);
    expect((await service.search(ask({ limit: '200' }), true)).items).toHaveLength(128);
    expect((await service.search(ask(), false)).lists.map(each => each.id)).toEqual(['visible']);
  });

  test('install, update and removal are visible while a list refresh is still running', async () => {
    const { service, world, timers } = rig();
    let slow = false;
    world.lists = [
      {
        id: 'public',
        name: 'Public',
        type: 'public',
        page: async () => {
          if (slow) return await new Promise(() => undefined);
          return { entries: [entry('pdf', '2')] };
        },
      },
    ];
    await service.refresh();
    slow = true;
    world.sources = [
      {
        id: MINE,
        name: 'Private refresh',
        type: 'yours',
        page: async () => await new Promise(() => undefined),
      },
    ];
    const refreshing = service.refresh();
    await settled();
    const facts = async () => {
      const answer = service.search(ask({ q: 'pdf' }), true);
      await settled();
      timers.fire(FIND_OWN_WAIT_MS);
      return (await answer).items[0];
    };
    world.installed = [{ match: 'public:public/pdf', version: '1' }];
    service.changed();
    expect(await facts()).toMatchObject({ installed: true, update: true });
    world.installed = [{ match: 'public:public/pdf', version: '2' }];
    service.changed();
    expect(await facts()).toMatchObject({ installed: true, update: false });
    world.installed = [];
    service.changed();
    expect(await facts()).toMatchObject({ installed: false, update: false });
    await service.close();
    await refreshing;
  });

  test('rejects well-shaped but unissued cursor positions and reapplies visibility on every page', async () => {
    const { service, world } = rig();
    world.lists = [list('public', 'public', () => [entry('a'), entry('b')])];
    await service.refresh();
    const first = await service.search(ask({ limit: '1' }), true);
    const raw = JSON.parse(atob(first.next as string)) as unknown[];
    raw[5] = `fit_${'z'.repeat(22)}`;
    await expect(service.search(ask({ cursor: btoa(JSON.stringify(raw)) }), true)).rejects.toThrow(FindCursorRefused);
    await expect(service.search(ask({ cursor: first.next as string }), false)).rejects.toThrow(FindCursorRefused);
    expect((await service.search(ask({ cursor: first.next as string }), true)).items.map(item => item.name)).toEqual([
      'b',
      'notes',
    ]);
  });

  test('starts in the background and cancels ignored page signals on close', async () => {
    const { service, world } = rig();
    let signalled: AbortSignal | undefined;
    world.lists = [
      {
        id: 'never',
        name: 'Never',
        type: 'public',
        page: async (_cursor, signal) => {
          signalled = signal;
          return await new Promise(() => undefined);
        },
      },
    ];
    service.start();
    await settled();
    await service.close();
    expect(signalled?.aborted).toBe(true);
    const stop = new AbortController();
    stop.abort();
    service.start(stop.signal);
    await service.refresh();
  });
});

test('inactive or throwing sources disappear at query time, before cleanup, and activate on the next source tick', async () => {
  const { index, store } = memoryIndex();
  const timers = handTimers();
  let active = true;
  let throws = false;
  let reads = 0;
  let delayCleanup = false;
  let release!: () => void;
  const cleanup = new Promise<void>(resolve => {
    release = resolve;
  });
  const service = new RegistryFindService({
    index: {
      ...index,
      retain: async (...args) => {
        if (delayCleanup) await cleanup;
        await index.retain(...args);
      },
    },
    own: async () => ({ sources: [], installed: [] }),
    lists: () => [
      {
        id: 'optional',
        name: 'Optional',
        type: 'public',
        active: () => {
          if (throws) throw new Error('off');
          return active;
        },
        page: async () => {
          reads += 1;
          return { entries: [entry('optional')] };
        },
      },
    ],
    now: () => 0,
    after: timers.after,
  });
  await service.refresh();
  const first = await service.search(ask(), false);
  const id = first.items[0]?.id as string;
  expect(first.items).toHaveLength(1);
  delayCleanup = true;
  active = false;
  expect((await service.search(ask(), false)).items).toEqual([]);
  expect((await service.search(ask(), false)).lists).toEqual([]);
  expect(await service.open(id, false)).toBeUndefined();
  // The complete copy is still there: hiding does not depend on deletion finishing.
  expect(store.row(id)).toBeDefined();
  throws = true;
  expect((await service.search(ask(), false)).items).toEqual([]);
  release();
  delayCleanup = false;
  await settled();
  active = true;
  throws = false;
  service.start(undefined, true);
  await settled();
  expect((await service.search(ask(), false)).items).toHaveLength(1);
  expect(reads).toBe(2);
  service.start(undefined, true);
  await settled();
  expect(reads).toBe(2);
  await service.close();
});

test('fleet readiness at boot does not wait for a private list that never answers', async () => {
  const { service, world } = rig();
  world.sources = [{ id: MINE, name: 'Private', type: 'yours', page: async () => await new Promise(() => undefined) }];
  world.lists = [list('public', 'public', () => [entry('visible')])];
  service.start();
  await settled();
  const answer = await service.search(ask(), false);
  expect(answer.items.map(item => item.name)).toEqual(['visible']);
  expect(answer.indexing).toBe(false);
  await service.close();
});

test('a failed boot discovery is owed again and succeeds on the next search', async () => {
  const { service, world, names } = rig();
  world.ownFails = true;
  await service.refresh();
  world.ownFails = false;
  expect(await names()).toEqual(['notes']);
});

test('turning off a source aborts its in-flight read and lets a new active read replace it', async () => {
  const { service, world } = rig();
  let active = true;
  const signals: AbortSignal[] = [];
  world.lists = [
    {
      id: 'switchable',
      name: 'Switchable',
      type: 'public',
      active: () => active,
      page: async (_cursor, signal) => {
        signals.push(signal);
        return await new Promise(() => undefined);
      },
    },
  ];
  service.start();
  await settled();
  expect(signals).toHaveLength(1);
  active = false;
  expect((await service.search(ask(), false)).lists).toEqual([]);
  expect(signals[0]?.aborted).toBe(true);
  active = true;
  service.start(undefined, true);
  await settled();
  expect(signals).toHaveLength(2);
  expect(signals[1]?.aborted).toBe(false);
  await service.close();
  expect(signals[1]?.aborted).toBe(true);
});

test('removal hides a downloaded registry row for a fleet caller while private refresh is stalled', async () => {
  const { service, world } = rig();
  const joined = 'downloaded';
  world.sources = [list(joined, 'joined', () => [entry('held', '2')], PUBLISHER)];
  world.installed = [{ match: `registry:${joined}/held`, version: '1' }];
  await service.refresh();
  const before = await service.search(ask(), false);
  const id = before.items[0]?.id as string;
  expect(before.items[0]).toMatchObject({ installed: true, update: true });
  world.sources = [
    { id: MINE, name: 'Private', type: 'yours', page: async () => await new Promise(() => undefined) },
    ...world.sources,
  ];
  const refreshing = service.refresh();
  await settled();
  world.installed = [];
  service.changed();
  expect((await service.search(ask(), false)).items).toEqual([]);
  expect(await service.open(id, false)).toBeUndefined();
  await service.close();
  await refreshing;
});

test('a filtered-out or missing list answers an empty page for either visibility scope', async () => {
  const { service, names } = rig();
  await service.refresh();
  expect(await names({ list: MINE }, false)).toEqual([]);
  expect(await names({ list: 'missing' }, false)).toEqual([]);
  expect(await names({ list: 'missing' }, true)).toEqual([]);
});
