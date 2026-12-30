import { describe, expect, test } from 'bun:test';
import { CrossingSchema, type Mark } from '../../contract/index.ts';
import { readContextsFile } from '../../daemon/lib/contexts-file.ts';
import { MarkBook, type MarkStore, together } from '../../daemon/lib/mark-book.ts';
import { markOf } from '../../daemon/lib/mark.ts';
import { SHOP } from '../support/shop.ts';

const known = readContextsFile(SHOP).contexts;
const [orders, stock, payments] = known as [Mark['contexts'][0], Mark['contexts'][0], Mark['contexts'][0]];
const mark = (contexts: Mark['contexts'], topic?: string): Mark => ({
  contexts,
  crossings: [],
  ...(topic === undefined ? {} : { topic }),
});

describe('naming the context of a thing', () => {
  test('takes a name in any case, once, and a crossing with its reason, once', () => {
    expect(
      markOf(known, {
        contexts: ['orders', 'Orders '],
        crossings: [
          { context: 'STOCK', why: 'needs the free amount' },
          { context: 'Stock', why: 'again' },
        ],
      }),
    ).toEqual({
      ok: true,
      value: { contexts: [orders], crossings: [{ context: 'Stock', why: 'needs the free amount' }] },
    });
  });

  test.each([
    [
      'a name that is not there',
      ['Ordrs'],
      [],
      'CONTEXTS.yaml has no context "Ordrs". It has: Orders, Stock, Payments.',
    ],
    ['no name', [], [], 'name the context it stands in'],
    ['too many', ['Orders', 'Stock', 'Payments'], [], 'one thing stands in at most 2 contexts: cut it in pieces'],
    [
      'a crossing into nowhere',
      ['Orders'],
      ['Ship'],
      'CONTEXTS.yaml has no context "Ship". It has: Orders, Stock, Payments.',
    ],
    ['a crossing into itself', ['Orders'], ['orders'], 'Orders is its own context, not a crossing'],
  ])('%s is refused in one sentence', (_name, contexts, crossings, error) => {
    expect(markOf(known, { contexts, crossings: crossings.map(context => ({ context, why: 'w' })) })).toEqual({
      ok: false,
      error,
    });
  });
});

describe('the marks in memory', () => {
  const shelf = (start: Record<string, Mark> = {}) => {
    const kept = new Map(Object.entries(start));
    let reads = 0;
    let broken = false;
    const store: MarkStore = {
      all: async () => {
        reads += 1;
        if (broken) throw new Error('the disk is gone');
        return new Map(kept);
      },
      write: async (id, value) => {
        if (broken) throw new Error('the disk is gone');
        kept.set(id, value);
      },
      remove: async id => {
        kept.delete(id);
      },
    };
    return { store, kept, reads: () => reads, break: (value: boolean) => (broken = value) };
  };

  test('are read once, and a change is in memory only when it is on the disk', async () => {
    const s = shelf({ F1: mark([orders]) });
    const book = new MarkBook(s.store);
    await book.warm();
    expect(await book.of('F1')).toEqual(mark([orders]));
    await book.set('F2', mark([stock]));
    expect(s.kept.get('F2')).toEqual(mark([stock]));
    s.break(true);
    await expect(book.set('F3', mark([stock]))).rejects.toThrow('the disk is gone');
    expect(await book.of('F3')).toBeUndefined();
    await book.set('F1', undefined);
    expect([await book.of('F1'), s.kept.has('F1'), s.reads()]).toEqual([undefined, false, 1]);
  });

  test('a read that failed is made again', async () => {
    const s = shelf({ F1: mark([orders]) });
    const book = new MarkBook(s.store);
    s.break(true);
    await expect(book.of('F1')).rejects.toThrow('the disk is gone');
    s.break(false);
    expect(await book.of('F1')).toEqual(mark([orders]));
  });

  test('a topic shows its own mark, else the contexts of its tasks once each, at most two, and every crossing of theirs once', async () => {
    const book = new MarkBook(
      shelf({
        F1: mark([orders], 'A7'),
        F2: { ...mark([orders, payments], 'A7'), crossings: [{ context: 'Stock', why: 'w' }] },
        F3: { ...mark([stock], 'A7'), crossings: [{ context: 'Stock', why: 'w' }] },
        F4: mark([stock], 'A8'),
        A9: mark([payments]),
      }).store,
    );
    expect(await book.ofTopic('A7')).toEqual({
      ...mark([orders, payments]),
      crossings: [{ context: 'Stock', why: 'w' }],
    });
    expect(await book.ofTopic('A8')).toEqual(mark([stock]));
    expect(await book.ofTopic('A9')).toEqual(mark([payments]));
    expect(await book.ofTopic('A10')).toBeUndefined();
    expect(together([])).toBeUndefined();
  });
});

test('a reason is one line: the two Unicode line ends become a space, and an ordinary one is refused before it comes here', () => {
  const made = markOf(known, { contexts: ['Orders'], crossings: [{ context: 'Stock', why: 'a\u2028\u2029b\u2028' }] });
  expect(made.ok && made.value.crossings).toEqual([{ context: 'Stock', why: 'a b' }]);
  expect(CrossingSchema.safeParse({ context: 'Stock', why: 'a\nb' }).success).toBe(false);
});
