import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import { WORKER_STATE_KEY, workerState } from '@ferretry/kernel/worker';
import { RegistryFindIndexState } from '../../../contract/storage.ts';
import { FindIndexDamaged, openFindStore } from '../../../daemon/adapters/find/index-store.ts';
import type { FindIndexRow, FindListHead, FindSearch, FindStore } from '../../../daemon/lib/find/port.ts';

const PUBLIC: FindListHead = { id: 'mcp-registry', name: 'MCP Registry', type: 'public' };
const MINE: FindListHead = { id: `cat_${'M'.repeat(22)}`, name: 'Mine', type: 'yours' };
const READ_AT = '2026-12-19T20:00:00Z';

let home: string;
let open: SqliteHandle[] = [];

/** The index over the kernel's own worker-side opener, as the worker builds it. */
const handleAt = (path: string): SqliteHandle => {
  const grant = { file: RegistryFindIndexState, path, label: 'registry/find-index' };
  const handle = workerState({ [WORKER_STATE_KEY]: [grant] }).sqlite(RegistryFindIndexState);
  open.push(handle);
  return handle;
};
const storeAt = (name = 'find-index.sqlite'): FindStore => openFindStore(handleAt(join(home, name)));

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'fy-find-'));
});
afterEach(async () => {
  for (const handle of open) handle.close();
  open = [];
  await rm(home, { recursive: true, force: true });
});

const row = (name: string, more: Partial<FindIndexRow> = {}): FindIndexRow => ({
  key: name,
  kind: 'mcp',
  name,
  screens: false,
  match: `public:${name}`,
  ...more,
});

const fill = (store: FindStore, list: FindListHead, rows: readonly FindIndexRow[]): void => {
  const generation = store.begin(list);
  store.add(list.id, generation, rows);
  store.commit(list.id, generation, READ_AT);
};

const ask = (store: FindStore, more: Partial<FindSearch> = {}) => {
  const answer = store.search({ q: '', installedOnly: false, includeYours: true, limit: 50, ...more });
  if (answer.stale) throw new Error('stale');
  return answer;
};
const names = (store: FindStore, more: Partial<FindSearch> = {}): string[] =>
  ask(store, more).hits.map(hit => hit.name);

/** Every page of a search, following each page's last row. */
const everyPage = (store: FindStore, more: Partial<FindSearch>, limit: number): string[] => {
  const seen: string[] = [];
  let after: FindSearch['after'];
  for (;;) {
    const page = ask(store, { ...more, limit, ...(after === undefined ? {} : { after }) });
    seen.push(...page.hits.map(hit => hit.name));
    const last = page.hits.at(-1);
    if (!page.more || last === undefined) return seen;
    after = { ...last.at, epoch: page.epoch };
  }
};

const CATALOGUE = [
  row('com.example/jq'),
  row('jq-helper'),
  row('jqx'),
  row('yaml-tool', { summary: 'like jq, for YAML' }),
  row('zed', { kind: 'skill', summary: 'nothing to see' }),
];

describe('a search', () => {
  test('ranks the exact name, then starts-with, then text matches', () => {
    const store = storeAt();
    fill(store, PUBLIC, CATALOGUE);
    expect(names(store, { q: 'jq' })).toEqual(['com.example/jq', 'jq-helper', 'jqx', 'yaml-tool']);
    expect(names(store, { q: 'com.example/jq' })).toEqual(['com.example/jq']);
    expect(names(store, { q: 'jq yaml' })).toEqual(['yaml-tool']);
  });

  test('lists everything by short name when nothing is typed, with each row’s list and facts', () => {
    const store = storeAt();
    fill(store, PUBLIC, [row('beta', { version: '2', summary: 'b', screens: true }), row('com.x/alpha')]);
    expect(ask(store).hits.map(({ at: _at, id, ...hit }) => [hit, id.slice(0, 4)])).toEqual([
      [{ kind: 'mcp', name: 'com.x/alpha', screens: false, list: PUBLIC, installed: false }, 'fit_'],
      [
        { kind: 'mcp', name: 'beta', summary: 'b', version: '2', screens: true, list: PUBLIC, installed: false },
        'fit_',
      ],
    ]);
  });

  test('floats what is downloaded to the top and says which version', () => {
    const store = storeAt();
    fill(store, PUBLIC, CATALOGUE);
    store.setInstalled([{ match: 'public:jqx', version: '1' }]);
    expect(names(store, { q: 'jq' })).toEqual(['jqx', 'com.example/jq', 'jq-helper', 'yaml-tool']);
    expect(ask(store, { q: 'jq' }).hits[0]).toMatchObject({ installed: true, installedVersion: '1' });
    expect(names(store, { installedOnly: true })).toEqual(['jqx']);
    store.setInstalled([]);
    expect(names(store, { installedOnly: true })).toEqual([]);
  });

  test('pages through every row once, in order, whatever the page size', () => {
    const store = storeAt();
    fill(store, PUBLIC, [...CATALOGUE, row('jq-b'), row('jq-c'), row('other-jq', { summary: 'jq' })]);
    store.setInstalled([
      { match: 'public:jqx', version: '1' },
      { match: 'public:jq-c', version: '1' },
    ]);
    for (const q of ['', 'jq']) {
      const whole = names(store, { q });
      for (const limit of [1, 2, 3, 50]) expect(everyPage(store, { q }, limit)).toEqual(whole);
      expect(new Set(whole).size).toBe(whole.length);
    }
  });

  test('narrows by kind, by list, and hides own registries from a caller who may not read them', () => {
    const store = storeAt();
    fill(store, PUBLIC, CATALOGUE);
    fill(store, MINE, [row('jq-mine', { kind: 'skill' })]);
    expect(names(store, { kind: 'skill' })).toEqual(['jq-mine', 'zed']);
    expect(names(store, { list: MINE.id })).toEqual(['jq-mine']);
    expect(names(store, { list: MINE.id, kind: 'mcp' })).toEqual([]);
    expect(names(store, { list: PUBLIC.id, q: 'jq' })).toHaveLength(4);
    expect(names(store, { includeYours: false, q: 'jq-mine' })).toEqual([]);
    expect(names(store, { q: 'jq-mine' })).toEqual(['jq-mine']);
  });

  test('takes what a person types as text, never as part of the query', () => {
    const store = storeAt();
    fill(store, PUBLIC, CATALOGUE);
    for (const q of ["jq' OR '1'='1", '%', '_', '"']) expect(names(store, { q })).toEqual([]);
  });
});

describe('one row by its id', () => {
  test('carries its key and its registry’s publisher, and says whether it is downloaded', () => {
    const store = storeAt();
    fill(store, PUBLIC, [row('pdf', { summary: 's', version: '2' })]);
    fill(store, { ...MINE, publisher: 'me' }, [row('notes')]);
    store.setInstalled([{ match: 'public:pdf', version: '1' }]);
    const [pdf, notes] = ask(store).hits;
    expect(store.row(pdf?.id as string)).toEqual({
      key: 'pdf',
      hit: {
        id: pdf?.id as string,
        kind: 'mcp',
        name: 'pdf',
        summary: 's',
        version: '2',
        screens: false,
        list: { id: PUBLIC.id, name: PUBLIC.name, type: 'public' },
        installed: true,
        installedVersion: '1',
      },
    });
    expect(store.row(notes?.id as string)).toMatchObject({ publisher: 'me', hit: { installed: false } });
    store.retain([MINE.id]);
    expect(store.row(pdf?.id as string)).toBeUndefined();
  });
});

describe('a list being read again', () => {
  test('keeps answering from the old copy until the new one is whole', () => {
    const store = storeAt();
    fill(store, PUBLIC, [row('old')]);
    const generation = store.begin(PUBLIC);
    store.add(PUBLIC.id, generation, [row('new')]);
    expect(names(store)).toEqual(['old']);
    store.commit(PUBLIC.id, generation, READ_AT, 'only the first 1 items are searched');
    expect(names(store)).toEqual(['new']);
    expect(ask(store).lists).toEqual([
      { ...PUBLIC, state: 'ready', readAt: READ_AT, note: 'only the first 1 items are searched' },
    ]);
  });

  test('keeps the old copy when the read fails, and ignores a copy a later read overtook', () => {
    const store = storeAt();
    fill(store, PUBLIC, [row('old')]);
    store.add(PUBLIC.id, store.begin(PUBLIC), [row('half')]);
    store.fail(PUBLIC.id, 'The list could not be read.');
    expect(names(store)).toEqual(['old']);
    expect(ask(store).lists[0]).toMatchObject({ state: 'failed', note: 'The list could not be read.' });

    const first = store.begin(PUBLIC);
    const second = store.begin(PUBLIC);
    store.add(PUBLIC.id, second, [row('newest')]);
    store.commit(PUBLIC.id, first, READ_AT);
    expect(names(store)).toEqual(['old']);
    store.commit(PUBLIC.id, second, READ_AT);
    expect(names(store)).toEqual(['newest']);
  });

  test('never shows rows left by a failed read, or by a list that went away, in a later copy', () => {
    const store = storeAt();
    fill(store, PUBLIC, [row('old')]);
    store.add(PUBLIC.id, store.begin(PUBLIC), [row('half-read')]);
    store.fail(PUBLIC.id, 'The list could not be read.');
    fill(store, PUBLIC, [row('whole')]);
    expect(names(store)).toEqual(['whole']);
    store.retain([]);
    store.retain([PUBLIC.id]);
    fill(store, PUBLIC, [row('back')]);
    expect(names(store)).toEqual(['back']);
  });

  test('says a list never read is still being read, and drops a list that is gone', () => {
    const store = storeAt();
    store.begin(MINE);
    expect(ask(store).lists).toEqual([{ ...MINE, state: 'reading' }]);
    expect(ask(store).built).toBe(false);
    store.built();
    expect(ask(store).built).toBe(true);
    fill(store, PUBLIC, CATALOGUE);
    store.retain([MINE.id]);
    expect(names(store)).toEqual([]);
    expect(ask(store).lists.map(list => list.id)).toEqual([MINE.id]);
  });

  test('sweeps replaced rows in bounded batches', () => {
    const store = storeAt();
    const many = Array.from({ length: 4_500 }, (_, index) => row(`n${index}`));
    fill(store, PUBLIC, many);
    fill(store, PUBLIC, [row('only')]);
    let batches = 1;
    while (store.sweep()) batches += 1;
    expect(batches).toBe(3);
    expect(names(store)).toEqual(['only']);
    store.retain([]);
    expect(store.sweep()).toBe(false);
    const db = handleAt(join(home, 'find-index.sqlite'));
    expect(db.query('SELECT (SELECT count(*) FROM items) AS items, (SELECT count(*) FROM lists) AS lists')).toEqual([
      { items: 0, lists: 0 },
    ]);
  });
});

describe('the file', () => {
  test('is built again from nothing when it is not a database, and a cursor from before is refused', async () => {
    const first = storeAt();
    fill(first, PUBLIC, CATALOGUE);
    const before = ask(first, { limit: 1 });
    for (const handle of open) handle.close();
    open = [];
    const path = join(home, 'find-index.sqlite');
    await Promise.all(['-wal', '-shm'].map(suffix => rm(`${path}${suffix}`, { force: true })));
    await writeFile(path, 'not a database at all, but long enough to be read as a header'.repeat(100));
    const rebuilt = storeAt();
    expect(names(rebuilt)).toEqual([]);
    const after = { ...(before.hits[0]?.at as NonNullable<FindSearch['after']>), epoch: before.epoch };
    expect(rebuilt.search({ q: '', installedOnly: false, includeYours: true, limit: 1, after })).toEqual({
      stale: true,
    });
  });

  test('that fails SQLite’s own check is refused, never read', () => {
    const broken = { query: () => [{ quick_check: 'row 1 missing from index' }] } as unknown as SqliteHandle;
    expect(() => openFindStore(broken)).toThrow(FindIndexDamaged);
  });
});

describe('review storage regressions', () => {
  test('publishes replacement headers and rows together', () => {
    const store = storeAt();
    fill(store, PUBLIC, [row('old')]);
    const generation = store.begin({ ...PUBLIC, name: 'Replacement', type: 'yours', publisher: 'private' });
    store.add(PUBLIC.id, generation, [row('new')]);
    expect(ask(store, { includeYours: false }).hits[0]?.list).toEqual(PUBLIC);
    expect(ask(store, { includeYours: false }).lists[0]?.name).toBe(PUBLIC.name);
    store.commit(PUBLIC.id, generation, READ_AT);
    expect(names(store, { includeYours: false })).toEqual([]);
    expect(ask(store).hits[0]?.list).toEqual({ ...PUBLIC, name: 'Replacement', type: 'yours' });
  });

  test('scopes chip limits and direct lookups inside storage', () => {
    const store = storeAt();
    for (let n = 0; n < 128; n += 1) fill(store, { ...MINE, id: `private-${n}` }, [row(`secret-${n}`)]);
    fill(store, PUBLIC, [row('visible')]);
    const hidden = ask(store).hits.find(hit => hit.list.type === 'yours')?.id as string;
    expect(store.row(hidden, false)).toBeUndefined();
    expect(ask(store, { includeYours: false }).lists.map(list => list.id)).toEqual([PUBLIC.id]);
    expect(names(store, { includeYours: false, q: 'visible' })).toEqual(['visible']);
    expect(names(store, { includeYours: false, q: 'secret', kind: 'mcp', list: 'private-0' })).toEqual([]);
    expect(names(store, { includeYours: false, q: 'vis' })).toEqual(['visible']);
    expect(names(store, { includeYours: false, q: 'ible' })).toEqual(['visible']);
  });

  test('a retired read cannot be reactivated or write rows after admission changed', () => {
    const store = storeAt();
    store.retain([PUBLIC.id]);
    const first = store.begin(PUBLIC);
    store.retain([]);
    while (store.sweep());
    expect(store.begin(PUBLIC)).toBe(0);
    store.add(PUBLIC.id, first, [row('late')]);
    store.commit(PUBLIC.id, first, READ_AT);
    expect(names(store)).toEqual([]);
    store.retain([PUBLIC.id]);
    const second = store.begin(PUBLIC);
    expect(second).toBeGreaterThan(first);
    store.add(PUBLIC.id, first, [row('stale')]);
    store.fail(PUBLIC.id, 'stale failure', first);
    store.add(PUBLIC.id, second, [row('current')]);
    store.commit(PUBLIC.id, second, READ_AT);
    expect(names(store)).toEqual(['current']);
  });

  test('50 refreshes reclaim retired headers and rows and reuse the same file pages', () => {
    const db = handleAt(join(home, 'bounded.sqlite'));
    const store = openFindStore(db);
    const pages = () => db.query<{ page_count: number }>('PRAGMA page_count')[0]?.page_count;
    let warmed: number | undefined;
    for (let n = 0; n < 50; n += 1) {
      const retired = { ...PUBLIC, id: `retired-${String(n).padStart(3, '0')}` };
      store.retain([PUBLIC.id, retired.id]);
      fill(store, retired, []);
      store.retain([PUBLIC.id]);
      fill(
        store,
        PUBLIC,
        Array.from({ length: 100 }, (_, i) => row(`row-${i}`)),
      );
      while (store.sweep());
      expect(db.query('SELECT (SELECT count(*) FROM items) AS items, (SELECT count(*) FROM lists) AS lists')).toEqual([
        { items: 100, lists: 1 },
      ]);
      if (n === 9) warmed = pages();
    }
    expect(pages()).toBe(warmed);
    store.retain([]);
    while (store.sweep());
    expect(db.query('SELECT count(*) AS lists FROM lists')).toEqual([{ lists: 0 }]);
  });
});

test('query-time source visibility hides cached rows and chips before retention cleanup', () => {
  const store = storeAt();
  fill(store, PUBLIC, [row('visible')]);
  const id = ask(store).hits[0]?.id as string;
  expect(ask(store, { sources: [] }).hits).toEqual([]);
  expect(ask(store, { sources: [] }).lists).toEqual([]);
  expect(store.row(id, false, [])).toBeUndefined();
  expect(names(store, { sources: [PUBLIC.id], includeYours: false })).toEqual(['visible']);
  expect(store.row(id, false, [PUBLIC.id])?.key).toBe('visible');
});

test('list filtering preserves distinct source identities with the same outward id and scopes each point lookup', () => {
  const store = storeAt();
  fill(store, MINE, [row('private')]);
  const publicHead = { id: MINE.id, source: `hook:${MINE.id}`, name: 'Public', type: 'public' as const };
  const generation = store.begin(publicHead);
  store.add(publicHead.source, generation, [row('public')]);
  store.commit(publicHead.source, generation, READ_AT);
  expect(names(store, { list: MINE.id })).toEqual(['private', 'public']);
  expect(names(store, { list: MINE.id, includeYours: false, sources: [publicHead.source] })).toEqual(['public']);
  expect(names(store, { list: MINE.id, includeYours: false, sources: [] })).toEqual([]);
  expect(names(store, { list: 'missing' })).toEqual([]);
});

test('download projections disappear on install removal before their list generation is replaced', () => {
  const store = storeAt();
  const joined = { ...PUBLIC, type: 'joined' as const };
  fill(store, joined, [row('download', { version: '2' })]);
  store.setInstalled([{ match: 'public:download', version: '1' }]);
  const id = ask(store).hits[0]?.id as string;
  expect(store.row(id)?.hit.installed).toBe(true);
  store.setInstalled([]);
  expect(names(store)).toEqual([]);
  expect(store.row(id)).toBeUndefined();
});
