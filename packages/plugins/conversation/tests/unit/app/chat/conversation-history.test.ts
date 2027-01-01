import { describe, expect, test } from 'bun:test';
import { JsonValueSchema } from '@ferretry/std';
import type { ObjectView } from '@ferretry/app';
import {
  AHEAD_ROWS,
  type ConversationPage,
  ConversationHistory,
  GONE_ROWS_MS,
} from '../../../../app/chat/conversation-history.ts';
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
  test('a new row leaves the list of gaps the one it was: every row on screen reads it, and would draw again', async () => {
    const history = new ConversationHistory({ page: () => new Promise(() => undefined) });
    history.accept(view(['a', 'b']));
    const none = history.get().holes;
    history.accept(view(['a', 'b', 'c']));
    expect(history.get().holes).toBe(none);
    // A gap that comes is a new list, and that one stays too.
    history.accept(view(['f', 'g'], 7));
    const one = history.get().holes;
    expect(one.size).toBe(1);
    history.accept(view(['f', 'g', 'h'], 8));
    expect(history.get().rows.at(-1)?.id).toBe('h');
    expect(history.get().holes).toBe(one);
  });
  test('rows stay on screen while a machine that has just started calls the log gone, and it goes on where it was', () => {
    const history = new ConversationHistory({ page: async () => page([]) });
    history.accept(view(['a', 'b']));
    const missing = { ...view([], 0), value: undefined, version: undefined };
    history.accept({ ...missing, status: 'gone' });
    history.accept({ ...missing, status: 'loading' });
    expect(history.get()).toMatchObject({ missing: true, status: 'live' });
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b']);
    history.accept(view(['a', 'b', 'c']));
    expect(history.get()).toMatchObject({ missing: false, status: 'live' });
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b', 'c']);
  });
  test('a wipe while the log is called gone leaves nothing standing: an empty chat that is loading', () => {
    const history = new ConversationHistory({ page: async () => page([]) });
    history.accept(view(['a']));
    history.accept({ ...view([], 0), value: undefined, version: undefined, status: 'gone' });
    history.accept({ ...view([], 0, 1), value: undefined, version: undefined, status: 'loading' });
    expect(history.get()).toMatchObject({ status: 'loading', missing: false, rows: [] });
  });
  /** A chat with rows on screen whose log the machine has just called gone; `due` is the end of the wait, run by hand. */
  const keptRows = (older: () => Promise<ReturnType<typeof page>> = async () => page([])) => {
    const waits: { readonly ms: number; readonly run: () => void }[] = [];
    const history = new ConversationHistory({
      page: older,
      after: (ms, run) => {
        const wait = { ms, run };
        waits.push(wait);
        return () => {
          if (waits.includes(wait)) waits.splice(waits.indexOf(wait), 1);
        };
      },
    });
    const missing = { ...view([], 0), value: undefined, version: undefined };
    history.accept(view(['a', 'b']));
    history.accept({ ...missing, status: 'gone' });
    expect(history.get()).toMatchObject({ missing: true, status: 'live' });
    return { history, missing, waits };
  };
  test('kept rows end after their time without any further answer: a lost link brings none', () => {
    const { history, missing, waits } = keptRows();
    expect(waits.map(wait => wait.ms)).toEqual([GONE_ROWS_MS]);
    history.accept({ ...missing, status: 'loading' });
    waits[0]?.run();
    expect(history.get()).toMatchObject({ status: 'gone', missing: false, rows: [], heldAt: undefined });
  });
  test('more answers "gone" do not make that time longer', () => {
    const { history, missing, waits } = keptRows();
    const [first] = waits;
    for (let answer = 0; answer < 4; answer += 1) {
      history.accept({ ...missing, status: 'loading' });
      history.accept({ ...missing, status: 'gone' });
    }
    expect(waits).toEqual([first!]);
    expect(history.get().rows).toHaveLength(2);
  });
  test('the log itself, a wipe and leaving the chat each call the end off', () => {
    const back = keptRows();
    back.history.accept(view(['a', 'b', 'c']));
    expect(back.waits).toEqual([]);
    const wiped = keptRows();
    wiped.history.accept({ ...wiped.missing, generation: 1, status: 'loading' });
    expect(wiped.waits).toEqual([]);
    const left = keptRows();
    left.history.stop();
    expect(left.waits).toEqual([]);
    left.history.start();
    expect(left.waits).toHaveLength(1);
  });
  test('an answer that cannot be read clears the kept rows', () => {
    for (const status of ['unreadable', 'unsupported'] as const) {
      const { history, missing, waits } = keptRows();
      history.accept({ ...missing, status });
      expect(history.get()).toMatchObject({ status, missing: false, rows: [] });
      expect(waits).toEqual([]);
    }
    const { history } = keptRows();
    history.accept({ ...view(['a', 'b']), value: 'not a log' });
    expect(history.get()).toMatchObject({ status: 'unreadable', missing: false, rows: [] });
  });
  test('a log that comes back takes the place of every row kept, in one step', async () => {
    const { history, missing } = keptRows(async () => page(['0', '9']));
    await history.loadOlder();
    expect(history.get().rows.length).toBeGreaterThan(2);
    history.accept({ ...missing, status: 'loading' });
    const drawn: number[] = [];
    history.subscribe(() => void drawn.push(history.get().rows.length));
    history.accept(view(['a', 'b']));
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b']);
    expect(history.get().history).toBe('more');
    expect(drawn).not.toContain(0);
  });
  test('a log that comes back shorter takes the rows behind its head away, also with an older page still on its way', async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    const { history, missing } = keptRows(
      async () =>
        await new Promise(resolve => {
          finish = resolve;
        }),
    );
    const older = history.loadOlder();
    history.accept({ ...missing, status: 'loading' });
    history.accept(view(['a'], 1));
    expect(history.get()).toMatchObject({ status: 'live', missing: false });
    expect(history.get().rows.map(row => row.id)).toEqual(['a']);
    finish(page(['0']));
    await older;
    expect(history.get().rows.map(row => row.id)).toEqual(['a']);
  });
  test('a log that is back but holds nothing yet does not blank the chat: the rows wait for its first ones', () => {
    const { history, waits } = keptRows();
    const nothing = { ...view([], 0), version: { epoch: 0, seq: 0 }, more: false };
    history.accept(nothing);
    history.accept({ ...nothing, status: 'stale' });
    history.accept(nothing);
    expect(history.get()).toMatchObject({ status: 'live', missing: true });
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b']);
    history.accept({ ...view(['a', 'b', 'c']), version: { epoch: 2, seq: 3 } });
    expect(history.get()).toMatchObject({ status: 'live', missing: false });
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b', 'c']);
    expect(waits).toEqual([]);
  });
  test('a log that is back and still holds nothing when the time ends is an empty conversation, not a missing one', () => {
    const { history, waits } = keptRows();
    history.accept({ ...view([], 0), version: { epoch: 0, seq: 0 }, more: false });
    waits[0]?.run();
    expect(history.get()).toMatchObject({ status: 'live', missing: false, rows: [], history: 'start' });
    history.accept({ ...view(['c']), version: { epoch: 2, seq: 1 } });
    expect(history.get().rows.map(row => row.id)).toEqual(['c']);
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
  /** The chat of a stopped ferret: the machine has no live rows of it, and its newest page was read. */
  const endedRows = async (ids: string[], next: string | null = null) => {
    const waits: number[] = [];
    const history = new ConversationHistory({
      page: async query => (query.before === undefined ? page(ids, next) : page(['A', 'B'])),
      after: ms => {
        waits.push(ms);
        return () => undefined;
      },
    });
    const missing = { ...view([], 0), value: undefined, version: undefined };
    history.accept({ ...missing, status: 'gone' });
    await history.loadOlder();
    const drawn: string[][] = [];
    history.subscribe(() => void drawn.push(history.get().rows.map(row => row.id)));
    return { history, missing, waits, drawn };
  };
  test('an ended ferret with its rows drawn is still asked for, and more answers "gone" never take those rows away', async () => {
    const { history, missing, waits, drawn } = await endedRows(['a', 'b']);
    expect(history.get()).toMatchObject({ absent: true, status: 'live' });
    for (let answer = 0; answer < 4; answer += 1) {
      history.accept({ ...missing, status: 'loading' });
      history.accept({ ...missing, status: 'gone' });
    }
    expect(history.get()).toMatchObject({ absent: true, missing: false, status: 'live', history: 'start' });
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b']);
    expect(waits).toEqual([]);
    expect(drawn).toEqual([]);
  });
  test('a resume brings the live rows behind the ones read, also behind older ones, and through a log that is still empty', async () => {
    const { history, missing, drawn } = await endedRows(['C', 'D'], '1.67');
    await history.loadOlder();
    expect(history.get().rows.map(row => row.id)).toEqual(['A', 'B', 'C', 'D']);
    history.accept({ ...missing, status: 'loading' });
    history.accept({ ...view([], 0), version: { epoch: 0, seq: 0 }, more: false });
    expect(history.get()).toMatchObject({ absent: true });
    expect(history.get().rows).toHaveLength(4);
    history.accept(view(['C', 'D', 'E']));
    expect(history.get()).toMatchObject({ absent: false, missing: false, status: 'live' });
    expect(history.get().rows.map(row => row.id)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(drawn.filter(ids => ids.length < 2)).toEqual([]);
  });
  test('a resume whose log was written anew takes the place of the rows read before it', async () => {
    const { history, drawn } = await endedRows(['a', 'b']);
    const anew = [{ ...row('c'), version: { epoch: 2, seq: 1 } }];
    history.accept({ ...view([]), value: JsonValueSchema.parse(anew), version: { epoch: 2, seq: 1 } });
    expect(history.get()).toMatchObject({ absent: false, status: 'live' });
    expect(history.get().rows.map(row => row.id)).toEqual(['c']);
    expect(drawn).toEqual([['c']]);
  });
  test('a ferret stopped again under an open chat: its page takes the place of the kept rows in one step, and it is asked for on', async () => {
    const { history, missing, waits } = keptRows(async () => page(['a', 'b', 'c']));
    expect(history.get().absent).toBe(true);
    const drawn: number[] = [];
    history.subscribe(() => void drawn.push(history.get().rows.length));
    await history.replaceKept();
    expect(waits).toEqual([]);
    history.accept({ ...missing, status: 'loading' });
    history.accept({ ...missing, status: 'gone' });
    expect(history.get()).toMatchObject({ absent: true, missing: false, status: 'live', history: 'start' });
    expect(drawn).toEqual([3]);
    history.accept(view(['a', 'b', 'c', 'd']));
    expect(history.get()).toMatchObject({ absent: false });
    expect(history.get().rows.map(row => row.id)).toEqual(['a', 'b', 'c', 'd']);
  });
  test('a page that is refused, is empty or comes too late leaves the kept rows to their time', async () => {
    for (const older of [async () => await Promise.reject(new Error('refused')), async () => page([])]) {
      const { history, waits } = keptRows(older);
      await history.replaceKept();
      expect(history.get()).toMatchObject({ absent: true, missing: true });
      expect(history.get().rows).toHaveLength(2);
      waits[0]?.run();
      expect(history.get()).toMatchObject({ absent: true, missing: false, status: 'gone', rows: [] });
    }
    const late = keptRows(async () => page(['0']));
    const reading = late.history.replaceKept();
    late.history.accept(view(['a', 'b', 'c']));
    await reading;
    expect(late.history.get().rows.map(row => row.id)).toEqual(['a', 'b', 'c']);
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
    await history.reach({ identity: source.identity, offset: 40 });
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
      around: async place => {
        jumps++;
        expect(place).toEqual({ identity: source.identity, offset: 40 });
        return { ...page([]), rows: [hit], first: '1.98', last: '1.98', hit: 'b', above: 'more' as const };
      },
    });
    history.accept(view(['z'], 122));
    expect(await history.reach({ identity: source.identity, offset: 40 })).toBe(true);
    expect(jumps).toBe(1);
    expect(pages).toBe(0);
    expect(history.get().rows.map(row => row.kind)).toEqual(['assistant-text', 'gap', 'assistant-text']);
    expect(await history.reach({ identity: source.identity, offset: 40 })).toBe(true);
    expect(jumps).toBe(1);
    await history.fillGap(history.get().rows[1]!.id);
    expect(pages).toBe(1);
    expect(history.get().rows.map(row => row.id)).toEqual(['b', 'c', 'z']);
  });

  test('a jump to a record id merges through the same path: the searched rows and their hole stay when the live window moves on', async () => {
    const asked: unknown[] = [];
    const hit = row('b');
    const history = new ConversationHistory({
      page: async () => page([]),
      around: async place => {
        asked.push(place);
        return { ...page([]), rows: [hit], first: '1.98', last: '1.98', hit: 'b', above: 'more' as const };
      },
    });
    history.accept(view(['y', 'z'], 122));
    // The row has no file place at all (an entries-based harness): it is found by its id.
    expect(await history.reach({ recordId: 'b' })).toBe(true);
    expect(asked).toEqual([{ recordId: 'b' }]);
    const ids = () =>
      history
        .get()
        .rows.filter(each => each.kind !== 'gap')
        .map(each => each.id);
    expect(ids()).toEqual(['b', 'y', 'z']);
    expect(history.get().holes.size).toBe(1);
    // The next live change (a newer row arrives) keeps the searched row and its hole.
    history.accept(view(['y', 'z', 'w'], 123));
    expect(ids()).toEqual(['b', 'y', 'z', 'w']);
    expect(history.get().holes.size).toBe(1);
    // A row already held is reached with no read.
    expect(await history.reach({ recordId: 'z' })).toBe(true);
    expect(await history.reach({ recordId: 'b' })).toBe(true);
    expect(asked).toHaveLength(1);
  });

  test('a record the log answers with other rows is not reached, and a changed epoch is refused', async () => {
    const history = new ConversationHistory({
      page: async () => page([]),
      around: async () => ({
        ...page([]),
        rows: [row('q')],
        first: '1.1',
        last: '1.1',
        hit: 'q',
        above: 'more' as const,
      }),
    });
    history.accept(view(['z'], 122));
    expect(await history.reach({ recordId: 'b' })).toBe(false);
    const moved = new ConversationHistory({
      page: async () => page([]),
      around: async () => ({
        ...page([]),
        rows: [row('b')],
        head: { epoch: 9, seq: 1 },
        first: '1.1',
        last: '1.1',
        hit: 'b',
        above: 'more' as const,
      }),
    });
    moved.accept(view(['z'], 122));
    expect(await moved.reach({ recordId: 'b' })).toBe(false);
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

describe('a chat opened again on a slow link: what came after the kept rows is asked for over the connection that stands first', () => {
  const kept = (ids: string[], generation = 0): ObjectView => ({
    ...view(ids, ids.length, generation),
    status: 'stale',
  });
  /** A history whose page reads are answered by hand. */
  const asked = () => {
    const queries: unknown[] = [];
    const answers: { give(value: ConversationPage): Promise<void>; refuse(): Promise<void> }[] = [];
    const history = new ConversationHistory({
      page: async query => {
        queries.push(query);
        return await new Promise((resolve, reject) => {
          answers.push({
            give: async value => {
              resolve(value);
              await Bun.sleep(0);
            },
            refuse: async () => {
              reject(new Error('invented refusal'));
              await Bun.sleep(0);
            },
          });
        });
      },
    });
    return { history, queries, answers };
  };
  const ids = (history: ConversationHistory): string[] => history.get().rows.map(row => row.id);

  test('the new rows are drawn behind the kept ones, the "as of" mark stays, and it is asked once', async () => {
    const { history, queries, answers } = asked();
    history.accept(kept(['a', 'b']));
    expect(queries).toEqual([{ afterId: 'b', max: AHEAD_ROWS, newest: true }]);
    expect(AHEAD_ROWS).toBe(10);
    await answers[0]?.give(page(['c', 'd']));
    expect(ids(history)).toEqual(['a', 'b', 'c', 'd']);
    expect(history.get()).toMatchObject({ status: 'stale', heldAt: 100, error: null });
    expect(history.get().holes.size).toBe(0);
    // The link comes and goes: Device Sync brings what is new from here on.
    history.accept(view(['a', 'b', 'c', 'd', 'e']));
    history.accept({ ...kept(['a', 'b', 'c', 'd', 'e']), value: JsonValueSchema.parse(['a', 'e', 'f'].map(row)) });
    expect(queries).toHaveLength(1);
  });

  test('live rows over the same ones are drawn once, and the live content of a row is the one shown', async () => {
    const { history, answers } = asked();
    history.accept(kept(['a', 'b']));
    await answers[0]?.give(page(['c']));
    const live = ['a', 'b', 'c', 'd'].map(id => ({ ...row(id), ...(id === 'c' ? { text: 'Invented c, whole' } : {}) }));
    history.accept({ ...view(['a']), value: JsonValueSchema.parse(live) });
    expect(ids(history)).toEqual(['a', 'b', 'c', 'd']);
    expect(history.get().rows[2]?.text).toBe('Invented c, whole');
    expect(history.get()).toMatchObject({ status: 'live', heldAt: undefined });
  });

  test('an answer that comes after the live rows changes nothing', async () => {
    const { history, answers } = asked();
    history.accept(kept(['a', 'b']));
    history.accept(view(['a', 'b', 'c', 'd']));
    const before = history.get();
    await answers[0]?.give(page(['c']));
    expect(history.get()).toBe(before);
  });

  test('a version with no row between the kept rows and the new ones is no hole', async () => {
    const { history, answers } = asked();
    history.accept(kept(['a', 'b']));
    await answers[0]?.give(page(['d']));
    expect(ids(history)).toEqual(['a', 'b', 'd']);
    expect(history.get().holes.size).toBe(0);
  });

  test('another epoch, rows out of order, an empty page and a refusal leave the chat as it was', async () => {
    const answered: ConversationPage[] = [
      { ...page(['c']), head: { epoch: 2, seq: 9 } },
      { ...page(['c']), head: null },
      page(['d', 'c']),
      page(['b', 'c']),
      page([]),
    ];
    for (const answer of [...answered, undefined]) {
      const { history, queries, answers } = asked();
      history.accept(kept(['a', 'b']));
      const before = history.get();
      await (answer === undefined ? answers[0]?.refuse() : answers[0]?.give(answer));
      expect(history.get()).toBe(before);
      expect(queries).toHaveLength(1);
    }
  });

  test('a wipe, a log written anew and leaving the chat fence an answer still on its way', async () => {
    const wiped = asked();
    wiped.history.accept(kept(['a']));
    wiped.history.accept({ ...view([], 0, 1), status: 'loading', value: undefined, version: undefined });
    await wiped.answers[0]?.give(page(['b']));
    expect(ids(wiped.history)).toEqual([]);
    const anew = asked();
    anew.history.accept(kept(['a']));
    anew.history.accept({ ...kept(['x']), version: { epoch: 2, seq: 1 } });
    await anew.answers[0]?.give(page(['b']));
    expect(ids(anew.history)).toEqual(['x']);
    const left = asked();
    left.history.accept(kept(['a']));
    left.history.stop();
    left.history.start();
    await left.answers[0]?.give(page(['b']));
    expect(ids(left.history)).toEqual(['a']);
  });

  test('nothing is asked for a chat with no kept rows, nor for one that opens on live rows and loses its link later', () => {
    const empty = asked();
    empty.history.accept({ ...view([], 0), status: 'loading', value: undefined, version: undefined });
    empty.history.accept(kept([]));
    expect(empty.queries).toEqual([]);
    const live = asked();
    live.history.accept(view(['a']));
    live.history.accept(kept(['a', 'b']));
    expect(live.queries).toEqual([]);
  });

  /** Live rows whose version is that of the last one, as a stream that catches up says it. */
  const live = (ids: string[]): ObjectView => view(ids, (ids.at(-1) as string).charCodeAt(0));
  const drawn = (history: ConversationHistory) => history.get().rows.map(row => (row.kind === 'gap' ? '|' : row.id));
  /** What a machine gives in one answer when more came than that: its newest rows, and it says so. */
  const last = (rows: ChatLogRow[]): ConversationPage => ({ ...page([], '1.1'), rows, newest: true });

  test('more new rows than that in one answer: the newest stand behind a gap, nothing is asked again, the live rows close it', async () => {
    const { history, queries, answers } = asked();
    history.accept(kept(['a', 'b']));
    await answers[0]?.give(last([row('m'), row('n')]));
    expect(drawn(history)).toEqual(['a', 'b', '|', 'm', 'n']);
    expect(queries).toHaveLength(1);
    history.accept(live(['a', 'b', 'c', 'l', 'm', 'n', 'o']));
    expect(drawn(history)).toEqual(['a', 'b', 'c', 'l', 'm', 'n', 'o']);
    expect(history.get().holes.size).toBe(0);
    expect(queries).toHaveLength(1);
  });

  test('the last kept row, written again behind a new one, stands there once, also when the live rows have come', async () => {
    const { history, answers } = asked();
    history.accept(kept(['a', 'b']));
    const again = { ...row('b'), version: { epoch: 1, seq: 'd'.charCodeAt(0) } };
    await answers[0]?.give({ ...page([]), rows: [row('c'), again, row('e')] });
    expect(drawn(history)).toEqual(['a', 'b', 'c', 'e']);
    const rows = [row('a'), row('b'), row('c'), row('e')];
    history.accept({ ...live(['e']), value: JsonValueSchema.parse(rows) });
    expect(drawn(history)).toEqual(['a', 'b', 'c', 'e']);
    expect(history.get().holes.size).toBe(0);
  });

  test('a chat with nothing new stays as it was, by one ask', async () => {
    const { history, queries, answers } = asked();
    history.accept(kept(['a', 'b']));
    const before = history.get();
    await answers[0]?.give(page([]));
    expect(history.get()).toBe(before);
    expect(queries).toHaveLength(1);
  });

  test('the newest page where the log lost the last kept row: it reaches back past it, so there is no gap and no row stands twice', async () => {
    const { history, queries, answers } = asked();
    history.accept(kept(['a', 'c']));
    const again = { ...row('a'), version: { epoch: 1, seq: 'd'.charCodeAt(0) } };
    await answers[0]?.give(last([row('b'), again, row('e')]));
    expect(drawn(history)).toEqual(['a', 'c', 'e']);
    expect(history.get().holes.size).toBe(0);
    expect(queries).toHaveLength(1);
  });

  /** A chat with more new rows than one ask brings, on a machine that does not give the newest by itself: they are asked for. */
  const busy = async () => {
    const chat = asked();
    chat.history.accept(kept(['a', 'b']));
    await chat.answers[0]?.give(page(['c', 'd'], '1.100'));
    await chat.answers[1]?.give(page(['m', 'n'], '1.109'));
    const gap = chat.history.get().rows.find(row => row.kind === 'gap')?.id as string;
    return { ...chat, gap };
  };

  test('more new rows than that lead to exactly one second ask, for the newest, which stand behind a gap', async () => {
    const { history, queries, gap } = await busy();
    expect(queries).toEqual([{ afterId: 'b', max: AHEAD_ROWS, newest: true }, { max: AHEAD_ROWS }]);
    expect(drawn(history)).toEqual(['a', 'b', '|', 'm', 'n']);
    expect(history.get()).toMatchObject({ status: 'stale', heldAt: 100, error: null });
    // Near the screen a gap asks for itself: not while the live rows are on their way.
    await history.fillGap(gap);
    history.accept({ ...kept(['a', 'b']), asOf: 200 });
    expect(queries).toHaveLength(2);
    expect(history.get().holes.get(gap)).toEqual({ loading: false });
  });

  test('live rows that catch up one by one close the gap, and nothing is asked for it', async () => {
    const { history, queries } = await busy();
    history.accept(live(['a', 'b', 'c']));
    expect(drawn(history)).toEqual(['a', 'b', 'c', '|', 'm', 'n']);
    history.accept(live(['a', 'b', 'c', 'l', 'm']));
    history.accept(live(['a', 'b', 'c', 'l', 'm', 'n', 'o']));
    expect(drawn(history)).toEqual(['a', 'b', 'c', 'l', 'm', 'n', 'o']);
    expect(history.get().holes.size).toBe(0);
    expect(queries).toHaveLength(2);
  });

  test('a live window that starts behind the kept rows leaves the gap, and then it is asked for', async () => {
    const { history, queries, answers } = await busy();
    history.accept(live(['l', 'm', 'n']));
    expect(drawn(history)).toEqual(['a', 'b', '|', 'l', 'm', 'n']);
    expect(queries.slice(2)).toEqual([{ afterId: 'b' }]);
    await answers[2]?.give(page(['c', 'k', 'l']));
    expect(drawn(history)).toEqual(['a', 'b', 'c', 'k', 'l', 'm', 'n']);
  });

  test('a live answer that is past the gap and brings no new row has it asked for too', async () => {
    const { history, queries, answers } = asked();
    const object = kept(['a', 'b']);
    history.accept(object);
    await answers[0]?.give(page(['c'], '1.99'));
    await answers[1]?.give(page(['m', 'n'], '1.109'));
    history.accept({ ...object, status: 'live' });
    expect(queries).toHaveLength(2);
    history.accept({ ...object, status: 'live', version: { epoch: 1, seq: 110 } });
    expect(queries.slice(2)).toEqual([{ afterId: 'b' }]);
  });

  test('a person may fill the gap before the live rows come', async () => {
    const { history, queries, answers, gap } = await busy();
    const filled = history.fillGap(gap, { quiet: false });
    expect(queries.slice(2)).toEqual([{ afterId: 'b' }]);
    await answers[2]?.give(page(['c', 'l', 'm']));
    await filled;
    expect(drawn(history)).toEqual(['a', 'b', 'c', 'l', 'm', 'n']);
  });

  test('results of tools whose call is behind the gap are left out', async () => {
    const result = (id: string) => ({ ...row(id), kind: 'tool-result' as const });
    for (const [rows, shown] of [
      [
        [result('k'), result('l'), row('m'), result('n')],
        ['a', 'b', '|', 'm', 'n'],
      ],
      [
        [result('m'), result('n')],
        ['a', 'b'],
      ],
    ] as const) {
      const { history, answers } = asked();
      history.accept(kept(['a', 'b']));
      await answers[0]?.give(page(['c'], '1.99'));
      await answers[1]?.give({ ...page([], '1.107'), rows: [...rows] });
      expect(drawn(history)).toEqual([...shown]);
    }
  });

  test('live rows that come before the second ask, or before its answer, end it', async () => {
    const before = asked();
    before.history.accept(kept(['a', 'b']));
    before.history.accept(live(['a', 'b', 'c']));
    await before.answers[0]?.give(page(['c'], '1.99'));
    expect(before.queries).toHaveLength(1);
    const between = asked();
    between.history.accept(kept(['a', 'b']));
    await between.answers[0]?.give(page(['c'], '1.99'));
    between.history.accept(live(['a', 'b', 'c']));
    const seen = between.history.get();
    await between.answers[1]?.give(page(['m', 'n'], '1.109'));
    expect(between.history.get()).toBe(seen);
    expect(between.queries).toHaveLength(2);
  });

  test('a second ask that is refused, or answers from another log, leaves the chat as it was', async () => {
    for (const answer of [undefined, { ...page(['m'], '1.109'), head: { epoch: 2, seq: 9 } }]) {
      const { history, queries, answers } = asked();
      history.accept(kept(['a', 'b']));
      const seen = history.get();
      await answers[0]?.give(page(['c'], '1.99'));
      await (answer === undefined ? answers[1]?.refuse() : answers[1]?.give(answer));
      expect(history.get()).toBe(seen);
      expect(queries).toHaveLength(2);
    }
  });
});
