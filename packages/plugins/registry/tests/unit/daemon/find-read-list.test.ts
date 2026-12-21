import { describe, expect, test } from 'bun:test';
import type { RegistryFindSourcePage } from '../../../contract/find.ts';
import { FIND_READ_LIMITS, type FindListSource, findRow, readFindList } from '../../../daemon/lib/find/read-list.ts';
import { handTimers, memoryIndex } from '../../support/find-index.ts';

const NOW = Date.parse('2026-12-19T20:00:00Z');
const PUBLIC = { id: 'mcp-registry', name: 'MCP Registry', type: 'public' } as const;
const entry = (key: string) => ({ key, kind: 'mcp' as const, name: key });
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

const listOf = (page: FindListSource['page'], name: string = PUBLIC.name): FindListSource => ({
  id: PUBLIC.id,
  name,
  type: 'public',
  page,
});

const rig = () => {
  const { index, store } = memoryIndex();
  const timers = handTimers();
  const ports = { index, now: () => NOW, after: timers.after };
  const seen = () => {
    const answer = store.search({ q: '', installedOnly: false, includeYours: true, limit: 200 });
    if (answer.stale) throw new Error('stale');
    return { names: answer.hits.map(hit => hit.name), list: answer.lists[0] };
  };
  return { ports, timers, seen };
};

describe('one entry from a list', () => {
  test('is bounded and cleaned before it is kept', () => {
    expect(
      findRow(
        { key: 'k', kind: 'mcp', name: ' a\u202E\nb ', summary: 'x'.repeat(400), version: '1.0', screens: true },
        PUBLIC,
      ),
    ).toEqual({
      key: 'k',
      kind: 'mcp',
      name: 'a b',
      summary: 'x'.repeat(280),
      version: '1.0',
      screens: true,
      match: 'public:mcp-registry/k',
    });
    expect(findRow({ key: 'k', kind: 'skill', name: 'n', screens: 'yes' }, { ...PUBLIC, type: 'joined' })).toEqual({
      key: 'k',
      kind: 'skill',
      name: 'n',
      screens: false,
      match: 'registry:mcp-registry/k',
    });
  });

  test('is left out when it has no usable key, kind or name', () => {
    for (const bad of [
      null,
      'mcp',
      { kind: 'mcp', name: 'n' },
      { key: '', kind: 'mcp', name: 'n' },
      { key: 'k'.repeat(513), kind: 'mcp', name: 'n' },
      { key: 'two\nlines', kind: 'mcp', name: 'n' },
      { key: 'k', kind: 'artifact', name: 'n' },
      { key: 'k', kind: 'mcp', name: '\u200B' },
    ])
      expect(findRow(bad, PUBLIC)).toBeUndefined();
  });
});

describe('reading a list', () => {
  test('takes every page and shows them together at the end', async () => {
    const { ports, seen, timers } = rig();
    const pages: Record<string, RegistryFindSourcePage> = {
      first: { entries: [entry('a'), entry('b')], next: '2' },
      '2': { entries: [entry('c'), { ...entry('d'), name: '' }] },
    };
    await readFindList(
      listOf(async cursor => pages[cursor ?? 'first'] as RegistryFindSourcePage),
      ports,
    );
    expect(seen()).toEqual({
      names: ['a', 'b', 'c'],
      list: { ...PUBLIC, state: 'ready', readAt: '2026-12-19T20:00:00.000Z' },
    });
    expect(timers.pending()).toBe(0);
  });

  test('keeps who signed a registry’s list', async () => {
    const { ports } = rig();
    await ports.index.setInstalled([{ match: `registry:${PUBLIC.id}/a`, version: '1' }]);
    await readFindList(
      { ...listOf(async () => ({ entries: [entry('a')] })), type: 'joined', publisher: 'them' },
      ports,
    );
    const found = await ports.index.search({ q: '', installedOnly: false, includeYours: true, limit: 1 });
    if (found.stale) throw new Error('stale');
    expect((await ports.index.row(found.hits[0]?.id as string))?.publisher).toBe('them');
  });

  test('names a list with no readable name by its id', async () => {
    const { ports, seen } = rig();
    await readFindList(
      listOf(async () => ({ entries: [] }), '\u200B'),
      ports,
    );
    expect(seen().list?.name).toBe(PUBLIC.id);
  });

  test('stops at the most rows, or pages, and says so', async () => {
    const rows = rig();
    await readFindList(
      listOf(async () => ({ entries: [entry('a'), entry('b'), entry('c')] })),
      rows.ports,
      { ...FIND_READ_LIMITS, rows: 2, batch: 1 },
    );
    expect(rows.seen().names).toEqual(['a', 'b']);
    expect(rows.seen().list?.note).toBe('Only the first 2 items are searched.');

    const pages = rig();
    let at = 0;
    await readFindList(
      listOf(async () => {
        at += 1;
        return { entries: [entry(`n${at}`)], next: String(at) };
      }),
      pages.ports,
      { ...FIND_READ_LIMITS, pages: 3 },
    );
    expect(pages.seen().names).toEqual(['n1', 'n2', 'n3']);
    expect(pages.seen().list?.note).toBe('Only the first 3 items are searched.');
  });

  test('keeps the older rows when a read fails, in this machine’s own words', async () => {
    const { ports, seen } = rig();
    await readFindList(
      listOf(async () => ({ entries: [entry('old')] })),
      ports,
    );
    await readFindList(
      listOf(async () => {
        throw new Error('<img src=x> the list said this');
      }),
      ports,
    );
    expect(seen().names).toEqual(['old']);
    expect(seen().list).toMatchObject({ state: 'failed', note: 'The list could not be read.' });
  });

  test('leaves a list that never answers, whether or not it heeds its signal', async () => {
    const { ports, seen, timers } = rig();
    let signalled: AbortSignal | undefined;
    const read = readFindList(
      listOf((_cursor, signal) => {
        signalled = signal;
        return new Promise(() => undefined);
      }),
      ports,
    );
    await settled();
    timers.fire();
    await read;
    expect(signalled?.aborted).toBe(true);
    expect(seen().list).toMatchObject({ state: 'failed', note: 'The list took too long to answer.' });
    expect(timers.pending()).toBe(0);
  });

  test('does not ask a list for a page once its whole read has run out of time', async () => {
    const { ports, seen, timers } = rig();
    let asked = 0;
    await readFindList(
      listOf(async () => {
        asked += 1;
        timers.fire();
        return { entries: [entry('a')], next: 'more' };
      }),
      ports,
    );
    expect(asked).toBe(1);
    expect(seen().list).toMatchObject({ state: 'failed', note: 'The list took too long to answer.' });
  });
});

describe('inconsistent and cancelled reads', () => {
  test('keeps the complete copy when a cursor repeats', async () => {
    const { ports, seen } = rig();
    await readFindList(
      listOf(async () => ({ entries: [entry('old')] })),
      ports,
    );
    let calls = 0;
    await readFindList(
      listOf(async () => ({ entries: [entry(`new-${++calls}`)], next: 'same' })),
      ports,
    );
    expect(calls).toBe(2);
    expect(seen().names).toEqual(['old']);
    expect(seen().list?.state).toBe('failed');
  });

  test('keeps the first duplicate key across pages and batches', async () => {
    const { ports, seen } = rig();
    await readFindList(
      listOf(async cursor =>
        cursor === undefined
          ? { entries: [entry('a')], next: 'second' }
          : { entries: [{ ...entry('a'), name: 'overwritten' }, entry('b')] },
      ),
      ports,
      { ...FIND_READ_LIMITS, batch: 1 },
    );
    expect(seen().names).toEqual(['a', 'b']);
  });

  test('does not commit when the final batch crosses the deadline, even before its timer fires', async () => {
    const { ports, seen } = rig();
    await readFindList(
      listOf(async () => ({ entries: [entry('old')] })),
      ports,
    );
    let now = NOW;
    const index = {
      ...ports.index,
      add: async (...args: Parameters<typeof ports.index.add>) => {
        await ports.index.add(...args);
        now += FIND_READ_LIMITS.readMs;
      },
    };
    await readFindList(
      listOf(async () => ({ entries: [entry('late')] })),
      { ...ports, index, now: () => now },
    );
    expect(seen().names).toEqual(['old']);
    expect(seen().list?.state).toBe('failed');
  });

  test('aborts a read in its final batch and joins it before returning', async () => {
    const { ports, seen } = rig();
    await readFindList(
      listOf(async () => ({ entries: [entry('old')] })),
      ports,
    );
    const stop = new AbortController();
    const index = {
      ...ports.index,
      add: async (...args: Parameters<typeof ports.index.add>) => {
        await ports.index.add(...args);
        stop.abort();
      },
    };
    await readFindList(
      listOf(async () => ({ entries: [entry('late')] })),
      { ...ports, index },
      FIND_READ_LIMITS,
      stop.signal,
    );
    expect(seen().names).toEqual(['old']);
    const page = () => {
      throw new Error('a stopped reader must not call this');
    };
    await readFindList(listOf(page), ports, FIND_READ_LIMITS, stop.signal);
    expect(seen().names).toEqual(['old']);
  });
});

test('does not call a source that storage did not admit', async () => {
  const { ports } = rig();
  let asked = false;
  await readFindList(
    listOf(async () => {
      asked = true;
      return { entries: [] };
    }),
    { ...ports, index: { ...ports.index, begin: async () => 0 } },
  );
  expect(asked).toBe(false);
});
