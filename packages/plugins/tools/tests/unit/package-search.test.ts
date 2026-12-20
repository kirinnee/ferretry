import { describe, expect, test } from 'bun:test';
import type { PackageEntry } from '../../contract/index.ts';
import {
  type PackageListSource,
  type PackageListStore,
  PackageSearch,
  parsePackageList,
  searchEntries,
} from '../../daemon/lib/package-search.ts';

const PIN_A = 'a'.repeat(40);
const PIN_B = 'b'.repeat(40);

const RAW = {
  packages: {
    jq: {
      version: '1.7.1',
      meta: {
        description: 'A lightweight and flexible command-line JSON processor',
        license: { spdxId: 'MIT', fullName: 'MIT License' },
        homepage: 'https://jqlang.github.io/jq/',
        platforms: ['x86_64-linux', 'aarch64-darwin'],
      },
    },
    jql: {
      version: '8',
      meta: { description: 'A JSON query language tool', license: [{ fullName: 'Apache 2' }, 'Free'] },
    },
    gojq: { meta: { description: 'Pure Go jq', platforms: ['x86_64-linux'] } },
    'python3Packages.requests': { version: '2.32', meta: { description: 'HTTP library', license: { weird: true } } },
    broken: 'not an object',
    '': { version: '1' },
  },
};

describe('parsePackageList', () => {
  test('keeps the live channel shape: jq has more than forty platforms', () => {
    // Arrange
    const platforms = [...Array.from({ length: 44 }, (_, index) => `arch${String(index)}-linux`), 'x86_64-linux'];
    const input = { packages: { jq: { version: '1.8.2', meta: { platforms } } } };
    // Act
    const actual = parsePackageList(input);
    // Assert: rejecting or truncating the systems would hide a real package or a real system match.
    expect(actual).toEqual([{ attr: 'jq', version: '1.8.2', platforms }]);
    expect(searchEntries(actual as PackageEntry[], { q: 'jq', system: 'x86_64-linux' }).total).toBe(1);
  });

  test('keeps the fields a person reads and drops what does not check', () => {
    const entries = parsePackageList(RAW);
    expect(entries?.map(entry => entry.attr)).toEqual(['jq', 'jql', 'gojq', 'python3Packages.requests']);
    expect(entries?.[0]).toEqual({
      attr: 'jq',
      version: '1.7.1',
      description: 'A lightweight and flexible command-line JSON processor',
      license: 'MIT',
      homepage: 'https://jqlang.github.io/jq/',
      platforms: ['x86_64-linux', 'aarch64-darwin'],
    });
    expect(entries?.[1]?.license).toBe('Apache 2, Free');
    expect(entries?.[2]).toEqual({ attr: 'gojq', description: 'Pure Go jq', platforms: ['x86_64-linux'] });
    expect(entries?.[3]).toEqual({ attr: 'python3Packages.requests', version: '2.32', description: 'HTTP library' });
  });

  test('a document that is not a package list is not one', () => {
    for (const raw of [
      undefined,
      'text',
      [],
      { packages: [] },
      { nothing: 1 },
      { packages: 3 },
      { packages: {} },
      { packages: { bad: null } },
      { packages: { jq: { version: '1' }, bad: null } },
      { packages: { jq: { version: '1' }, bad: null, worse: 42 } },
      { packages: { '': {}, ['x'.repeat(201)]: {}, jq: {} } },
    ])
      expect(parsePackageList(raw)).toBeUndefined();
    expect(parsePackageList({ packages: { odd: { meta: 'text', version: 4 } } })).toEqual([{ attr: 'odd' }]);
  });
});

describe('searchEntries', () => {
  const entries = parsePackageList(RAW) as readonly PackageEntry[];

  test('the exact name first, then names that start with it, hold it, then descriptions', () => {
    const found = searchEntries(entries, { q: 'jq' });
    expect(found.results.map(entry => entry.attr)).toEqual(['jq', 'jql', 'gojq']);
    expect(found.total).toBe(3);
    expect(searchEntries(entries, { q: 'json' }).results.map(entry => entry.attr)).toEqual(['jq', 'jql']);
  });

  test('every word has to match, the limit cuts the list but not the count, and an empty match is empty', () => {
    expect(searchEntries(entries, { q: 'json processor' }).results.map(entry => entry.attr)).toEqual(['jq']);
    expect(searchEntries(entries, { q: 'json', limit: 1 })).toMatchObject({ total: 2, results: [{ attr: 'jq' }] });
    expect(searchEntries(entries, { q: 'nothing like this' })).toEqual({ total: 0, results: [] });
  });

  test('a system keeps the packages that build there, and those that name no system', () => {
    expect(searchEntries(entries, { q: 'jq', system: 'aarch64-darwin' }).results.map(entry => entry.attr)).toEqual([
      'jq',
      'jql',
    ]);
    expect(searchEntries(entries, { q: 'requests', system: 'aarch64-darwin' }).results).toHaveLength(1);
  });

  test('equal ranks sort by length then name', () => {
    const same: PackageEntry[] = [{ attr: 'xb-tool' }, { attr: 'xa-tool' }, { attr: 'x-tool-long' }];
    expect(searchEntries(same, { q: 'x' }).results.map(entry => entry.attr)).toEqual([
      'xa-tool',
      'xb-tool',
      'x-tool-long',
    ]);
  });
});

class FakeSource implements PackageListSource {
  pins: (string | Error)[] = [PIN_A];
  lists: (unknown | Error)[] = [RAW];
  pinReads = 0;
  listReads = 0;
  async pin(): Promise<string> {
    this.pinReads += 1;
    const next = this.pins.length > 1 ? (this.pins.shift() as string | Error) : (this.pins[0] as string | Error);
    if (next instanceof Error) throw next;
    return next;
  }
  async list(): Promise<unknown> {
    this.listReads += 1;
    const next = this.lists.length > 1 ? this.lists.shift() : this.lists[0];
    if (next instanceof Error) throw next;
    await Promise.resolve();
    return next;
  }
}

class FakeStore implements PackageListStore {
  kept = new Map<string, readonly PackageEntry[]>();
  async read(pin: string) {
    return this.kept.get(pin);
  }
  async write(pin: string, entries: readonly PackageEntry[]) {
    this.kept = new Map([[pin, entries]]);
  }
  async held() {
    return [...this.kept.keys()][0];
  }
}

function build() {
  const source = new FakeSource();
  const store = new FakeStore();
  const clock = { now: 0 };
  const search = new PackageSearch({ source, store, clock: { nowMs: () => clock.now }, pinTtlMs: 1000 });
  return { source, store, clock, search };
}

describe('PackageSearch: the list is read once per pin', () => {
  test('the first search reads the list; later ones use it, and the pin is asked again only after its time', async () => {
    const { source, search, clock } = build();
    expect(await search.search({ q: 'jq' })).toMatchObject({ pin: PIN_A, from: 'fetched', total: 3 });
    expect(await search.search({ q: 'jql' })).toMatchObject({ from: 'stored', total: 1 });
    expect([source.pinReads, source.listReads]).toEqual([1, 1]);
    clock.now = 2000;
    expect(await search.search({ q: 'jq' })).toMatchObject({ pin: PIN_A, from: 'stored' });
    expect([source.pinReads, source.listReads]).toEqual([2, 1]);
  });

  test('searches at the same moment share one read', async () => {
    const { source, search } = build();
    await Promise.all([search.search({ q: 'jq' }), search.search({ q: 'jq' }), search.search({ q: 'jql' })]);
    expect([source.pinReads, source.listReads]).toEqual([1, 1]);
  });

  test('a moved pin reads the list again and the old copy goes', async () => {
    const { source, search, clock, store } = build();
    await search.search({ q: 'jq' });
    source.pins = [PIN_B];
    clock.now = 5000;
    expect(await search.search({ q: 'jq' })).toMatchObject({ pin: PIN_B, from: 'fetched' });
    expect([...store.kept.keys()]).toEqual([PIN_B]);
  });

  test('a copy kept from an earlier run is used without reading the channel list', async () => {
    const { source, search, store } = build();
    store.kept.set(PIN_A, parsePackageList(RAW) as PackageEntry[]);
    expect(await search.search({ q: 'jq' })).toMatchObject({ pin: PIN_A, from: 'stored' });
    expect(source.listReads).toBe(0);
  });

  test('a pin read again that did not move keeps the list in memory', async () => {
    const { source, search, clock } = build();
    await search.search({ q: 'jq' });
    clock.now = 5000;
    await search.search({ q: 'jq' });
    expect(source.listReads).toBe(1);
  });
});

describe('PackageSearch: when the channel cannot be read', () => {
  test('invalid refreshes keep the last good in-memory list and never overwrite it', async () => {
    // Arrange
    const { source, search, store, clock } = build();
    await search.search({ q: 'jq' });
    source.pins = [PIN_B];
    // Act / Assert: malformed, empty, and mostly invalid documents all preserve the good pin.
    for (const raw of [{ other: true }, { packages: {} }, { packages: { jq: {}, bad: null, worse: false } }]) {
      source.lists = [raw];
      clock.now += 2000;
      expect(await search.search({ q: 'jq' })).toMatchObject({ pin: PIN_A, from: 'stored', total: 3 });
      expect([...store.kept.keys()]).toEqual([PIN_A]);
    }
    source.lists = [RAW];
    clock.now += 2000;
    expect(await search.search({ q: 'jq' })).toMatchObject({ pin: PIN_B, from: 'fetched' });
  });

  test('an invalid refresh after restart returns the persisted held list on that same request', async () => {
    // Arrange
    const { source, search, store } = build();
    store.kept.set(PIN_B, parsePackageList(RAW) as PackageEntry[]);
    source.lists = [{ packages: {} }];
    // Act / Assert
    expect(await search.search({ q: 'jq' })).toMatchObject({ pin: PIN_B, from: 'stored', total: 3 });
    expect([...store.kept.keys()]).toEqual([PIN_B]);
  });

  test('with a copy kept it answers from it; with none it says why', async () => {
    const { source, search, store } = build();
    source.pins = [new Error('offline')];
    expect(await search.search({ q: 'jq' })).toEqual({
      unavailable: expect.stringContaining('no package list is kept'),
    });
    store.kept.set(PIN_B, parsePackageList(RAW) as PackageEntry[]);
    expect(await search.search({ q: 'jq' })).toMatchObject({ pin: PIN_B, from: 'stored' });
    // and what is held in memory is used while the channel stays away
    store.kept.clear();
    expect(await search.search({ q: 'jq' })).toMatchObject({ pin: PIN_B, from: 'stored' });
  });

  test('a list that cannot be read after a pin falls back too, and a list in a form not known is said so', async () => {
    const { source, search } = build();
    source.lists = [new Error('reset')];
    expect(await search.search({ q: 'jq' })).toHaveProperty('unavailable');
    source.lists = [{ other: true }];
    expect(await search.search({ q: 'jq' })).toEqual({ unavailable: expect.stringContaining('not in the form') });
  });

  test('a copy that is named but cannot be read is not used', async () => {
    const { source, search, store } = build();
    source.pins = [new Error('offline')];
    store.held = async () => PIN_A;
    expect(await search.search({ q: 'jq' })).toHaveProperty('unavailable');
  });
});
