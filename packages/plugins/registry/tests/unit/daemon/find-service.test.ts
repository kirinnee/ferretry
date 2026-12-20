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
  };
  const service = new RegistryFindService({
    index,
    own: async () => {
      world.ownReads += 1;
      await world.ownWaits;
      if (world.ownFails) throw new Error('damaged');
      return { sources: [list(MINE, 'yours', () => world.mine)], installed: world.installed };
    },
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
    world.installed = [{ match: 'public:pdf', version: '1.0' }];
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
  const at = { epoch: 'e', group: 1, tier: 2, sort: 'ünicode', id: 'fit_x' };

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
