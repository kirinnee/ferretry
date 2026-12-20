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
  SERVE_SLICE,
  retryAfterMs,
} from '../../daemon/lib/list.ts';
import { answer, harness, HOUR, NOW, server, type Harness } from './support.ts';

const signal = new AbortController().signal;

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
    const stranded = list.page('f:a/one:1.0.0', signal);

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
    const rows = Array.from({ length: SERVE_SLICE + 5 }, (_, at): [string, string, string] => [
      `x/${String(at)}`,
      '',
      '',
    ]);
    readBefore(h, { rows, checkedAt: NOW });
    const list = new McpRegistryList(h.deps);

    // Act
    const first = await list.page(undefined, signal);
    const second = await list.page(first.next, signal);

    // Assert
    expect([first.entries.length, first.next, second.entries.length, second.next]).toEqual([
      SERVE_SLICE,
      `k:${String(SERVE_SLICE)}`,
      5,
      undefined,
    ]);
    await expect(list.page('k:-1', signal)).rejects.toThrow('never gave');
    await expect(list.page('k:x', signal)).rejects.toThrow('never gave');
    await expect(list.page('weird', signal)).rejects.toThrow('never gave');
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
