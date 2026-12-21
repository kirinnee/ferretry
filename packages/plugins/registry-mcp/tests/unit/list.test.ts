import { describe, expect, test } from 'bun:test';
import type { RegistryFindEntry, RegistryFindSourcePage } from '@ferretry/plugin-registry/contract';
import {
  FAILED_WAIT_MS,
  FULL_READ_AGAIN_MS,
  MAX_CHANGE_PAGES,
  MIN_READ_GAP_MS,
  McpRegistryList,
  OVERLAP_MS,
  PAGE_GAP_MS,
  REFUSED_WAIT_MS,
  retryAfterMs,
} from '../../daemon/lib/list.ts';
import { MCP_REGISTRY_PART_ROWS as PART } from '../../contract/index.ts';
import { answer, harness, HOUR, NOW, server, type Harness } from './support.ts';

const signal = new AbortController().signal;

test('public review availability follows the current added choice without reading the network or cache', () => {
  const h = harness();
  const list = new McpRegistryList(h.deps);
  expect(list.active()).toBe(true);
  h.added = false;
  expect(list.active()).toBe(false);
  h.added = true;
  expect(list.active()).toBe(true);
  expect(h.urls).toEqual([]);
  expect(h.saved).toEqual([]);
});

/** Reads the whole list the way Find does: page after page from the first. */
async function readAll(list: McpRegistryList): Promise<RegistryFindEntry[]> {
  const entries: RegistryFindEntry[] = [];
  let cursor: string | undefined;
  do {
    const page: RegistryFindSourcePage = await list.page(cursor, signal);
    entries.push(...page.entries);
    cursor = page.next;
  } while (cursor !== undefined);
  return entries;
}

const names = (entries: readonly RegistryFindEntry[]) => entries.map(entry => entry.name).sort();

/** A list already read in full an hour ago, holding `a/one` and `a/two`. */
function readBefore(h: Harness, over: Partial<NonNullable<Harness['cache']>> = {}) {
  h.cache = {
    since: new Date(NOW - HOUR - OVERLAP_MS).toISOString(),
    fullAt: NOW - HOUR,
    checkedAt: NOW - HOUR,
    rows: [
      ['a/one', 'First', '1.0.0'],
      ['a/two', '', ''],
    ],
    ...over,
  };
}

test('an empty kept list is empty, but a cursor past its parts reports an interrupted read', async () => {
  const h = harness();
  readBefore(h, { rows: [], checkedAt: NOW });
  const list = new McpRegistryList(h.deps);
  expect(await list.page(undefined, signal)).toEqual({ entries: [] });
  await expect(list.page('k:0:1', signal)).rejects.toThrow('The read was interrupted; it starts again next time.');
  expect(h.urls).toEqual([]);
});

describe('the MCP Registry list, read in full', () => {
  test('reads every page, newest versions only, pausing between pages, and keeps the rows when the last arrives', async () => {
    // Arrange
    const h = harness();
    h.replies = [answer([server('a/one')], 'a/one:1.0.0'), answer([server('a/two', '2.0.0')])];
    const list = new McpRegistryList(h.deps);

    // Act
    const entries = await readAll(list);

    // Assert
    expect(entries).toEqual([
      { key: 'a/one', kind: 'mcp', name: 'a/one', summary: 'About a/one', version: '1.0.0' },
      { key: 'a/two', kind: 'mcp', name: 'a/two', summary: 'About a/two', version: '2.0.0' },
    ]);
    expect(entries.every(entry => entry.screens === undefined)).toBe(true);
    expect(h.urls.map(url => new URL(url).searchParams.get('cursor'))).toEqual([null, 'a/one:1.0.0']);
    expect(h.urls.every(url => new URL(url).searchParams.get('version') === 'latest')).toBe(true);
    expect(h.sleeps).toEqual([PAGE_GAP_MS]);
    expect(h.saved).toHaveLength(1);
    expect(h.saved[0]).toMatchObject({ fullAt: NOW, checkedAt: NOW, since: new Date(NOW - OVERLAP_MS).toISOString() });
    expect(h.saved[0]?.rows.map(row => row[0])).toEqual(['a/one', 'a/two']);
  });

  test('a server that is no longer active is not offered by a full read either', async () => {
    // Arrange
    const h = harness();
    h.replies = [answer([server('a/one'), server('a/old', '1.0.0', 'deprecated')])];

    // Act
    const entries = await readAll(new McpRegistryList(h.deps));

    // Assert
    expect(names(entries)).toEqual(['a/one']);
  });

  test('keeps no more rows than the cache may hold', async () => {
    // Arrange
    const h = harness();
    h.replies = [answer([server('a/one'), server('a/two'), server('a/three')])];

    // Act
    const entries = await readAll(new McpRegistryList({ ...h.deps, maxRows: 2 }));

    // Assert
    expect(names(entries)).toEqual(['a/one', 'a/two']);
    expect(h.saved[0]?.rows).toHaveLength(2);
  });

  test('a read cut off between pages is not kept, and the next page asked from a restart is refused', async () => {
    // Arrange
    const h = harness();
    const list = new McpRegistryList(h.deps);

    // Act
    const stranded = list.page('f:0:a/one:1.0.0', signal);

    // Assert
    await expect(stranded).rejects.toThrow('interrupted');
  });

  test('without a cache file it reads in full, and a cache that cannot be read counts as none', async () => {
    // Arrange
    const h = harness();
    h.failLoad = true;
    h.replies = [answer([server('a/one')])];

    // Act
    const entries = await readAll(new McpRegistryList(h.deps));

    // Assert
    expect(names(entries)).toEqual(['a/one']);
  });

  test('a cache that cannot be written costs only the next restart a full read', async () => {
    // Arrange
    const h = harness();
    h.failSave = true;
    h.replies = [answer([server('a/one')])];

    // Act and assert
    expect(names(await readAll(new McpRegistryList(h.deps)))).toEqual(['a/one']);
  });

  test('a registry that lists nothing is kept as a list with no rows, handed to Find as one empty page without asking again', async () => {
    // Arrange
    const h = harness();
    h.replies = [answer([])];
    const list = new McpRegistryList(h.deps);

    // Act
    const first = await readAll(list);
    const again = await readAll(list);

    // Assert
    expect([first, again]).toEqual([[], []]);
    expect(h.saved[0]?.rows).toEqual([]);
    expect(h.urls).toHaveLength(1);
  });
});

describe('the MCP Registry list, read again', () => {
  test('asks only for what changed since the last read began, merges it, and hands Find the whole list', async () => {
    // Arrange
    const h = harness();
    readBefore(h);
    h.clock.now = NOW;
    h.replies = [answer([server('a/two', '2.0.0', 'deleted'), server('a/three', '3.0.0'), server('a/one', '1.1.0')])];
    const list = new McpRegistryList(h.deps);

    // Act
    const entries = await readAll(list);

    // Assert
    const asked = new URL(h.urls[0] ?? '');
    expect(asked.searchParams.get('updated_since')).toBe(new Date(NOW - HOUR - OVERLAP_MS).toISOString());
    expect(h.urls).toHaveLength(1);
    expect(entries.map(entry => [entry.name, entry.version])).toEqual([
      ['a/one', '1.1.0'],
      ['a/three', '3.0.0'],
    ]);
    expect(h.saved[0]).toMatchObject({
      fullAt: NOW - HOUR,
      checkedAt: NOW,
      since: new Date(NOW - OVERLAP_MS).toISOString(),
    });
  });

  test('follows the pages of changes with a pause between them', async () => {
    // Arrange
    const h = harness();
    readBefore(h);
    h.replies = [answer([server('a/three')], 'a/three:1.0.0'), answer([server('a/four')])];

    // Act
    const entries = await readAll(new McpRegistryList(h.deps));

    // Assert
    expect(names(entries)).toEqual(['a/four', 'a/one', 'a/three', 'a/two']);
    expect(h.sleeps).toEqual([PAGE_GAP_MS]);
  });

  test('does not ask the registry again inside the polite gap, and serves what it kept', async () => {
    // Arrange
    const h = harness();
    readBefore(h, { checkedAt: NOW - MIN_READ_GAP_MS + 60_000 });
    const list = new McpRegistryList(h.deps);

    // Act
    const entries = await readAll(list);

    // Assert
    expect(h.urls).toEqual([]);
    expect(names(entries)).toEqual(['a/one', 'a/two']);
  });

  test('reads the whole list again after a week, as a check on what the incremental reads cannot see', async () => {
    // Arrange
    const h = harness();
    readBefore(h, { fullAt: NOW - FULL_READ_AGAIN_MS - 1 });
    h.replies = [answer([server('a/only')])];

    // Act
    const entries = await readAll(new McpRegistryList(h.deps));

    // Assert
    expect(names(entries)).toEqual(['a/only']);
    expect(new URL(h.urls[0] ?? '').searchParams.has('updated_since')).toBe(false);
  });

  test('reads the whole list when so much changed that asking for changes is no cheaper', async () => {
    // Arrange
    const h = harness();
    readBefore(h);
    h.replies = [
      ...Array.from({ length: MAX_CHANGE_PAGES }, () => answer([server('a/x')], 'a/x:1.0.0')),
      answer([server('a/full')]),
    ];

    // Act
    const entries = await readAll(new McpRegistryList(h.deps));

    // Assert
    expect(names(entries)).toEqual(['a/full']);
    expect(h.urls).toHaveLength(MAX_CHANGE_PAGES + 1);
  });

  test('serves a long list in slices Find can take in turn', async () => {
    // Arrange
    const h = harness();
    const rows = Array.from({ length: PART + 5 }, (_, at): [string, string, string] => [`x/${String(at)}`, '', '']);
    readBefore(h, { rows, checkedAt: NOW });
    const list = new McpRegistryList(h.deps);

    // Act
    const first = await list.page(undefined, signal);
    const second = await list.page(first.next, signal);

    // Assert
    expect([first.entries.length, first.next, second.entries.length, second.next]).toEqual([
      PART,
      'k:0:1',
      5,
      undefined,
    ]);
    await expect(list.page('k:0:-1', signal)).rejects.toThrow('never gave');
    await expect(list.page('k:0:x', signal)).rejects.toThrow('never gave');
    await expect(list.page('weird', signal)).rejects.toThrow('never gave');
  });

  test('a place Find kept from a longer list is refused once the list has been read shorter: never guessed', async () => {
    // Arrange
    const h = harness();
    const rows = Array.from({ length: PART + 5 }, (_, at): [string, string, string] => [`x/${String(at)}`, '', '']);
    readBefore(h, { rows, checkedAt: NOW });
    const list = new McpRegistryList(h.deps);
    // The place of the second part, as the list gave it while it held two parts.
    const second = (await list.page(undefined, signal)).next;
    h.clock.now = NOW + FULL_READ_AGAIN_MS + HOUR;
    h.replies = [answer([server('a/only')])];
    await readAll(list);

    // Act
    const stale = list.page(second, signal);

    // Assert
    await expect(stale).rejects.toThrow('interrupted');
    expect(await list.status()).toMatchObject({
      state: 'failed',
      rows: 1,
      note: 'The read was interrupted; it starts again next time.',
    });
  });

  test('a new change is kept past the limit only for a server already kept', async () => {
    // Arrange
    const h = harness();
    readBefore(h);
    h.replies = [answer([server('a/one', '9.0.0'), server('new/server')])];
    const list = new McpRegistryList({ ...h.deps, maxRows: 2 });

    // Act
    await list.page(undefined, signal);

    // Assert
    const kept = h.saved[0]?.rows ?? [];
    expect(kept).toHaveLength(2);
    expect(kept.find(row => row[0] === 'a/one')?.[2]).toBe('9.0.0');
    expect(kept.some(row => row[0] === 'new/server')).toBe(false);
  });
});

describe('the MCP Registry list, when it does not work', () => {
  test('is refused while it is not added, and asks nothing', async () => {
    // Arrange
    const h = harness();
    h.added = false;
    const list = new McpRegistryList(h.deps);

    // Act and assert
    expect(list.active()).toBe(false);
    await expect(list.page(undefined, signal)).rejects.toThrow('not been added');
    expect(h.urls).toEqual([]);
    h.added = true;
    expect(list.active()).toBe(true);
  });

  test('says it could not be reached, and leaves it alone for a few minutes', async () => {
    // Arrange
    const h = harness();
    h.replies = [new Error('offline')];
    const list = new McpRegistryList(h.deps);

    // Act and assert
    await expect(list.page(undefined, signal)).rejects.toThrow('could not be reached');
    await expect(list.page(undefined, signal)).rejects.toThrow('left alone');
    expect(h.urls).toHaveLength(1);
    h.clock.now += FAILED_WAIT_MS + 1;
    h.replies = [answer([server('a/one')])];
    expect(names(await readAll(list))).toEqual(['a/one']);
  });

  test('keeps away for as long as the registry asked after a refusal', async () => {
    // Arrange
    const h = harness();
    h.replies = [new Response('slow down', { status: 429, headers: { 'retry-after': '120' } })];
    const list = new McpRegistryList(h.deps);

    // Act and assert
    await expect(list.page(undefined, signal)).rejects.toThrow('answered 429');
    h.clock.now += 119_000;
    await expect(list.page(undefined, signal)).rejects.toThrow('left alone');
    h.clock.now += 2_000;
    h.replies = [answer([server('a/one')])];
    expect(names(await readAll(list))).toEqual(['a/one']);
  });

  test('a refusal that names no wait is waited out for a quarter of an hour; an ordinary error is not', async () => {
    // Arrange
    const h = harness();
    h.replies = [new Response('', { status: 503 }), new Response('', { status: 500 }), answer([server('a/one')])];
    const list = new McpRegistryList(h.deps);

    // Act and assert
    await expect(list.page(undefined, signal)).rejects.toThrow('answered 503');
    h.clock.now += REFUSED_WAIT_MS + 1;
    await expect(list.page(undefined, signal)).rejects.toThrow('answered 500');
    expect(names(await readAll(list))).toEqual(['a/one']);
  });

  test('an answer that is not JSON, not the list, or too large fails the read', async () => {
    // Arrange
    const h = harness();
    const list = new McpRegistryList(h.deps);

    // Act and assert
    h.replies = [new Response('<html>', { status: 200 })];
    await expect(list.page(undefined, signal)).rejects.toThrow('something else');
    h.replies = [Response.json({ servers: 7 })];
    await expect(list.page(undefined, signal)).rejects.toThrow('something else');
    h.replies = [new Response('x'.repeat(2 * 1024 * 1024 + 10), { status: 200 })];
    await expect(list.page(undefined, signal)).rejects.toThrow('something else');
  });

  test('an answer whose body breaks off fails the read in words', async () => {
    // Arrange
    const h = harness();
    const broken = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error('reset'));
        },
      }),
    );
    h.replies = [broken];

    // Act and assert
    await expect(new McpRegistryList(h.deps).page(undefined, signal)).rejects.toThrow('could not be read');
  });
});

describe('the MCP Registry list, said to the person', () => {
  test('is off until added, reads (with how far) while the first read runs, then on with when', async () => {
    // Arrange
    const h = harness();
    h.added = false;
    h.replies = [answer([server('a/one')], 'a/one:1.0.0'), answer([server('a/two')])];
    const list = new McpRegistryList(h.deps);

    // Act
    const off = await list.status();
    h.added = true;
    const waiting = await list.status();
    const first = await list.page(undefined, signal);
    const reading = await list.status();
    await list.page(first.next, signal);
    const on = await list.status();

    // Assert
    expect(off).toEqual({ added: false, state: 'off', rows: 0 });
    expect(waiting).toEqual({ added: true, state: 'reading', rows: 0 });
    expect(reading).toEqual({ added: true, state: 'reading', rows: 1 });
    expect(on).toEqual({ added: true, state: 'on', rows: 2, readAt: new Date(NOW).toISOString() });
  });

  test('says why a read failed, keeps the rows it had, and is on again after one that works', async () => {
    // Arrange
    const h = harness();
    readBefore(h, { checkedAt: NOW - 2 * HOUR });
    h.replies = [new Response('', { status: 500 }), answer([server('a/three')])];
    const list = new McpRegistryList(h.deps);

    // Act
    await list.page(undefined, signal).catch(() => undefined);
    const failed = await list.status();
    await readAll(list);
    const again = await list.status();

    // Assert
    expect(failed).toMatchObject({ state: 'failed', rows: 2, note: 'The MCP Registry answered 500.' });
    expect(again).toMatchObject({ state: 'on', rows: 3 });
  });

  test('a failure that is not one of its own is worded as this machine words it', async () => {
    // Arrange
    const h = harness();
    h.replies = [answer([server('a/one')], 'a/one:1.0.0')];
    const list = new McpRegistryList({
      ...h.deps,
      sleep: async () => {
        throw new Error('the clock broke');
      },
    });
    const first = await list.page(undefined, signal);

    // Act
    await expect(list.page(first.next, signal)).rejects.toThrow('the clock broke');

    // Assert
    expect(await list.status()).toMatchObject({ state: 'failed', note: 'The MCP Registry could not be read.' });
  });

  test('taking it away forgets what was read', async () => {
    // Arrange
    const h = harness();
    h.replies = [answer([server('a/one')])];
    const list = new McpRegistryList(h.deps);
    await readAll(list);

    // Act
    list.reset();

    // Assert
    expect(await list.status()).toEqual({ added: true, state: 'reading', rows: 0 });
  });
});

describe('a first read that stops part way', () => {
  test('goes on from the page it reached, handing Find what it holds first, and asks the registry nothing it already has', async () => {
    // Arrange
    const h = harness();
    h.replies = [
      answer([server('a/one')], 'a/one:1.0.0'),
      answer([server('a/two')], 'a/two:1.0.0'),
      new Response('', { status: 500 }),
    ];
    const list = new McpRegistryList(h.deps);
    const first = await list.page(undefined, signal);
    const second = await list.page(first.next, signal);
    await expect(list.page(second.next, signal)).rejects.toThrow('answered 500');
    h.clock.now += 2 * HOUR;
    h.replies = [answer([server('a/three')])];

    // Act
    const again = await readAll(list);

    // Assert
    expect(names(again)).toEqual(['a/one', 'a/three', 'a/two']);
    expect(h.urls.map(url => new URL(url).searchParams.get('cursor'))).toEqual([
      null,
      'a/one:1.0.0',
      'a/two:1.0.0',
      'a/two:1.0.0',
    ]);
    expect(h.saved).toHaveLength(1);
    expect(h.saved[0]?.rows).toHaveLength(3);
  });

  test('is not asked again at once after a refusal, and starts again from the first page when it was left for a day', async () => {
    // Arrange
    const h = harness();
    h.replies = [
      answer([server('a/one')], 'a/one:1.0.0'),
      new Response('', { status: 429, headers: { 'retry-after': '60' } }),
    ];
    const list = new McpRegistryList(h.deps);
    const first = await list.page(undefined, signal);
    await expect(list.page(first.next, signal)).rejects.toThrow('answered 429');

    // Act and assert
    await expect(list.page(undefined, signal)).rejects.toThrow('left alone');
    h.clock.now += 25 * HOUR;
    h.replies = [answer([server('a/fresh')])];
    expect(names(await readAll(list))).toEqual(['a/fresh']);
    expect(new URL(h.urls.at(-1) ?? '').searchParams.has('cursor')).toBe(false);
  });

  test('a place in a stopped read that is no longer there is refused, never guessed', async () => {
    // Arrange
    const h = harness();
    const list = new McpRegistryList(h.deps);

    // Act and assert
    await expect(list.page('b:0:0', signal)).rejects.toThrow('interrupted');
  });

  test('hands a long held read in slices, and a bad place is refused', async () => {
    // Arrange
    const h = harness();
    const pages = Array.from({ length: 11 }, (_, page) =>
      answer(
        Array.from({ length: page === 10 ? 3 : 100 }, (_, at) => server(`x/${String(page * 100 + at)}`)),
        `x/p${String(page)}:1.0.0`,
      ),
    );
    h.replies = [...pages, new Response('', { status: 500 })];
    const list = new McpRegistryList(h.deps);
    let next: string | undefined;
    for (let page = 0; page < 11; page += 1) next = (await list.page(page === 0 ? undefined : next, signal)).next;
    await expect(list.page(next, signal)).rejects.toThrow('answered 500');
    h.clock.now += HOUR;
    h.replies = [answer([])];

    // Act
    const a = await list.page(undefined, signal);
    const b = await list.page(a.next, signal);

    // Assert
    expect([a.entries.length, a.next, b.entries.length, b.next]).toEqual([PART, 'b:0:1', 3, 'f:0:x/p10:1.0.0']);
    await expect(list.page('b:0:-1', signal)).rejects.toThrow('never gave');
  });
});

describe('Retry-After', () => {
  test('reads seconds and dates, caps them, and ignores what says nothing', () => {
    expect(retryAfterMs('30', NOW)).toBe(30_000);
    expect(retryAfterMs(new Date(NOW + 60_000).toUTCString(), NOW)).toBe(60_000);
    expect(retryAfterMs('999999999', NOW)).toBe(6 * HOUR);
    expect(retryAfterMs('0', NOW)).toBeUndefined();
    expect(retryAfterMs('soon', NOW)).toBeUndefined();
    expect(retryAfterMs(null, NOW)).toBeUndefined();
  });
});

/** A page the registry has not answered yet: the test says when it does. */
function held(servers: readonly unknown[], next?: string) {
  let arrive: () => void = () => undefined;
  const arrived = new Promise<void>(resolve => {
    arrive = resolve;
  });
  const reply = async (): Promise<Response> => {
    await arrived;
    return answer(servers, next);
  };
  return { reply, arrive };
}

describe('a read belongs to one activation', () => {
  test('taking the list away while the last page is on its way: that page neither saves nor publishes', async () => {
    // Arrange
    const h = harness();
    const last = held([server('a/two')]);
    h.replies = [answer([server('a/one')], 'a/one:1.0.0'), last.reply];
    const list = new McpRegistryList(h.deps);
    const first = await list.page(undefined, signal);
    const reading = list.page(first.next, signal);
    reading.catch(() => undefined);

    // Act
    await list.reset();
    last.arrive();

    // Assert
    await expect(reading).rejects.toThrow('taken away or added again');
    expect(h.saved).toEqual([]);
    expect(h.cache).toBeUndefined();
    expect(h.cleared).toBeGreaterThan(0);
    expect(await list.status()).toMatchObject({ rows: 0 });
  });

  test('taking it away, then adding it again, while the old read still runs: the old read is over, the new one is whole', async () => {
    // Arrange
    const h = harness();
    const old = held([server('old/two')]);
    h.replies = [answer([server('old/one')], 'old/one:1.0.0'), old.reply];
    const list = new McpRegistryList(h.deps);
    const first = await list.page(undefined, signal);
    const reading = list.page(first.next, signal);
    reading.catch(() => undefined);

    // Act
    await list.reset();
    list.activate();
    h.replies = [answer([server('new/one')])];
    const entries = await readAll(list);
    old.arrive();

    // Assert
    await expect(reading).rejects.toThrow('taken away or added again');
    expect(names(entries)).toEqual(['new/one']);
    expect(h.saved).toHaveLength(1);
    expect(h.saved[0]?.rows.map(row => row[0])).toEqual(['new/one']);
    expect(h.cache?.rows.map(row => row[0])).toEqual(['new/one']);
  });

  test('the cache is not written when the activation ends between the last page and the save', async () => {
    // Arrange
    const h = harness();
    h.replies = [answer([server('a/one')])];
    const list = new McpRegistryList(h.deps);
    h.beforeWrite = () => list.activate();

    // Act and assert
    await expect(readAll(list)).rejects.toThrow('taken away or added again');
    expect(h.saved).toEqual([]);
  });

  test('a read that ended because of its activation is not shown as the list failing', async () => {
    // Arrange
    const h = harness();
    const last = held([server('a/two')]);
    h.replies = [answer([server('a/one')], 'a/one:1.0.0'), last.reply];
    const list = new McpRegistryList(h.deps);
    const first = await list.page(undefined, signal);
    const reading = list.page(first.next, signal);
    reading.catch(() => undefined);
    await list.reset();
    list.activate();

    // Act
    last.arrive();
    await reading.catch(() => undefined);

    // Assert
    expect((await list.status()).state).toBe('reading');
  });
});

describe('the kept rows are read from disk once, however many ask at the same moment', () => {
  test('status() and page() at once on a kept list make no full read', async () => {
    // Arrange
    const h = harness();
    readBefore(h, { checkedAt: NOW - 60_000 });
    let loads = 0;
    const load = h.deps.cache.load;
    h.deps.cache.load = async () => {
      loads += 1;
      await new Promise(resolve => setTimeout(resolve, 5));
      return await load();
    };
    const list = new McpRegistryList(h.deps);

    // Act
    const [status, page] = await Promise.all([list.status(), list.page(undefined, signal)]);

    // Assert
    expect(h.urls).toEqual([]);
    expect(loads).toBe(1);
    expect([status.state, status.rows, names(page.entries)]).toEqual(['on', 2, ['a/one', 'a/two']]);
  });

  test('page() then status() at once the other way round reads the list from disk once as well', async () => {
    // Arrange
    const h = harness();
    readBefore(h, { checkedAt: NOW - 60_000 });
    const list = new McpRegistryList(h.deps);

    // Act
    const [page, status] = await Promise.all([list.page(undefined, signal), list.status()]);

    // Assert
    expect(h.urls).toEqual([]);
    expect([page.entries.length, status.state]).toEqual([2, 'on']);
  });
});
