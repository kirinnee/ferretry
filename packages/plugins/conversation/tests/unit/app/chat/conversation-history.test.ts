import { describe, expect, test } from 'bun:test';
import { JsonValueSchema } from '@ferretry/std';
import type { ObjectView } from '@ferretry/app';
import { ConversationHistory } from '../../../../app/chat/conversation-history.ts';
import type { ChatLogRow } from '../../../../app/chat/conversation-rows.ts';

const row = (id: string): ChatLogRow => ({
  id,
  version: { epoch: 1, seq: id.charCodeAt(0) },
  kind: 'assistant-text',
  text: `Invented ${id}`,
});
const view = (ids: string[], seq = ids.length, generation = 0): ObjectView => ({
  id: 'conversation:f',
  generation,
  status: 'live',
  value: JsonValueSchema.parse(ids.map(row)),
  version: { epoch: 1, seq },
  asOf: 100,
  more: true,
  gaps: [],
});
const page = (ids: string[], next: string | null = null) => ({
  rows: ids.map(row),
  next,
  below: next === null ? ('start' as const) : ('more' as const),
  head: { epoch: 1, seq: 9 },
});

describe('log history joined with the shared sync store', () => {
  test('a wiped object clears its held timestamp along with its rows', () => {
    const history = new ConversationHistory({ page: async () => page([]) });
    history.accept({ ...view(['a']), status: 'stale' });
    expect(history.get().heldAt).toBe(100);
    history.accept({ ...view([], 0, 1), status: 'gone', value: undefined });
    expect(history.get().rows).toEqual([]);
    expect(history.get().heldAt).toBeUndefined();
  });
  test('a log asked for again while it is gone keeps saying gone until there is an answer', () => {
    const history = new ConversationHistory({ page: async () => page([]) });
    const missing = { ...view([], 0), value: undefined, version: undefined };
    history.accept({ ...missing, status: 'gone' });
    history.accept({ ...missing, status: 'loading' });
    expect(history.get()).toMatchObject({ status: 'gone', history: 'unavailable' });
    history.accept(view(['a']));
    expect(history.get()).toMatchObject({ status: 'live' });
    expect(history.get().rows.map(row => row.id)).toEqual(['a']);
  });
  test('an ended ferret opens from the newest log page without a live window', async () => {
    const queries: unknown[] = [];
    const history = new ConversationHistory({
      page: async query => {
        queries.push(query);
        return page(['a', 'b']);
      },
    });
    history.accept({ ...view([], 0), status: 'gone', value: undefined });
    await history.loadOlder();
    expect(queries).toEqual([{}]);
    expect(history.get()).toMatchObject({ status: 'live', history: 'start' });
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b']);
  });

  test('an earlier page arriving after a search jump stays in its own place', async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    const source = { via: 'transcript' as const, identity: '0123456789abcdef', offset: 40, length: 10 };
    const history = new ConversationHistory({
      page: async () =>
        await new Promise(resolve => {
          finish = resolve;
        }),
      around: async () => ({
        ...page([]),
        rows: [{ ...row('b'), source }],
        first: '1.98',
        last: '1.98',
        hit: 'b',
        above: 'more' as const,
      }),
    });
    history.accept(view(['z'], 122));
    const pending = history.loadOlder();
    await history.reach(40, source.identity);
    finish(page(['y'], '1.121'));
    await pending;
    expect(
      history
        .get()
        .rows.filter(row => row.kind !== 'gap')
        .map(row => row.id),
    ).toEqual(['b', 'y', 'z']);
  });

  test('a distant search uses one around read and a forward-filled hole, not a backward walk', async () => {
    let pages = 0,
      jumps = 0;
    const source = { via: 'transcript' as const, identity: '0123456789abcdef', offset: 40, length: 10 };
    const hit = { ...row('b'), source };
    const history = new ConversationHistory({
      page: async query => {
        pages++;
        expect(query).toEqual({ afterId: 'b' });
        return page(['c', 'z']);
      },
      around: async (identity, offset) => {
        jumps++;
        expect(identity).toBe(source.identity);
        expect(offset).toBe(40);
        return { ...page([]), rows: [hit], first: '1.98', last: '1.98', hit: 'b', above: 'more' as const };
      },
    });
    history.accept(view(['z'], 122));
    expect(await history.reach(40, source.identity)).toBe(true);
    expect(jumps).toBe(1);
    expect(pages).toBe(0);
    expect(history.get().rows.map(row => row.kind)).toEqual(['assistant-text', 'gap', 'assistant-text']);
    expect(await history.reach(40, source.identity)).toBe(true);
    expect(jumps).toBe(1);
    await history.fillGap(history.get().rows[1]!.id);
    expect(pages).toBe(1);
    expect(history.get().rows.map(row => row.id)).toEqual(['b', 'c', 'z']);
  });

  test('a sleeping chat loads at most ten pages and continues at its remembered hole', async () => {
    let calls = 0;
    const history = new ConversationHistory({
      page: async () => {
        calls++;
        // Each backward page advances in log version; the last one reaches the held prefix.
        const seqs = calls > 10 ? Array.from({ length: 15 }, (_, i) => 97 + i) : [122 - calls];
        return {
          ...page([], calls > 10 ? null : `1.${122 - calls}`),
          rows: seqs.map(seq => ({ ...row(seq === 97 ? 'a' : `bridge-${seq}`), version: { epoch: 1, seq } })),
        };
      },
    });
    history.accept(view(['a']));
    history.accept(view(['z'], 100));
    for (let i = 0; i < 40; i++) await Promise.resolve();
    expect(calls).toBe(10);
    const gap = history.get().rows.find(row => row.kind === 'gap');
    expect(gap).toBeDefined();
    await history.fillGap(gap!.id);
    expect(calls).toBe(11);
    expect(history.get().rows.some(row => row.kind === 'gap')).toBe(false);
    expect(history.get().rows.at(-1)?.id).toBe('z');
  });

  test('reconnect retries the hole after an error even when live rows now overlap', async () => {
    let calls = 0;
    const history = new ConversationHistory({
      page: async () => {
        if (++calls === 1) throw new Error('invented disconnected host');
        return page(['a', 'b', 'z']);
      },
    });
    history.accept(view(['a']));
    history.accept(view(['z'], 100));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const live = view(['z'], 100);
    history.accept({ ...live, status: 'stale' });
    history.accept(live);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(calls).toBe(2);
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b', 'z']);
  });

  test('first page and live rows are drawn once in order', () => {
    const history = new ConversationHistory({ page: async () => page([]) });
    history.accept(view(['a', 'b']));
    history.accept(view(['a', 'b', 'c']));
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b', 'c']);
  });

  test('prepends older rows while live rows arrive without overwriting either', async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    const calls: unknown[] = [];
    const history = new ConversationHistory({
      page: async query => {
        calls.push(query);
        return await new Promise(resolve => {
          finish = resolve;
        });
      },
    });
    history.accept(view(['c', 'd']));
    const pending = history.loadOlder();
    history.accept(view(['c', 'd', 'e']));
    finish(page(['a', 'b', 'c']));
    await pending;
    expect(calls).toEqual([{ beforeId: 'c' }]);
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(history.get().history).toBe('start');
  });

  test('a wiped generation clears history and fences an older page still in flight', async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    const history = new ConversationHistory({
      page: async () =>
        await new Promise(resolve => {
          finish = resolve;
        }),
    });
    history.accept(view(['b']));
    const pending = history.loadOlder();
    history.accept({ ...view([], 0, 1), status: 'gone', value: undefined });
    finish(page(['a']));
    await pending;
    expect(history.get().rows).toEqual([]);
  });

  test('same-epoch reset overlaps earlier history without duplicates', async () => {
    const history = new ConversationHistory({ page: async () => page(['a', 'b']) });
    history.accept(view(['c', 'd']));
    await history.loadOlder();
    history.accept(view(['d', 'e'], 5));
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  test('an epoch rebuild drops coordinates and pending pages of the old log', async () => {
    const history = new ConversationHistory({ page: async () => page(['a']) });
    history.accept(view(['b']));
    await history.loadOlder();
    history.accept({ ...view(['new'], 1), version: { epoch: 2, seq: 1 } });
    expect(history.get().rows.map(row => row.id)).toEqual(['new']);
  });

  test('retention never says the start when earlier rows were removed', async () => {
    const history = new ConversationHistory({ page: async () => ({ ...page(['a']), below: 'gone' }) });
    history.accept(view(['b']));
    await history.loadOlder();
    expect(history.get().history).toBe('gone');
  });

  test('page failure keeps every row and offers retry; duplicate callers share one load', async () => {
    let attempts = 0;
    const history = new ConversationHistory({
      page: async () => {
        if (++attempts === 1) throw new Error('invented host unavailable');
        return page(['a']);
      },
    });
    history.accept(view(['b']));
    const first = history.loadOlder();
    expect(history.loadOlder()).toBe(first);
    await first;
    expect(history.get()).toMatchObject({ history: 'error', error: 'invented host unavailable' });
    await history.loadOlder();
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b']);
  });
});
