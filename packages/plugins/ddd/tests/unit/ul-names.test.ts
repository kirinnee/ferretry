import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/kernel/contract';
import { MAX_SPACE_NAMES } from '@ferretry/plugin-ul/contract';
import type { Mark } from '../../contract/index.ts';
import { readContextsFile } from '../../daemon/lib/contexts-file.ts';
import { MarkBook } from '../../daemon/lib/mark-book.ts';
import { type ThingReads, Things } from '../../daemon/lib/things.ts';
import { ulNames } from '../../daemon/lib/ul-names.ts';
import { SHOP } from '../support/shop.ts';

const [orders, stock, payments] = readContextsFile(SHOP).contexts as [
  Mark['contexts'][0],
  Mark['contexts'][0],
  Mark['contexts'][0],
];
const LEAD = 'f-lead' as FerretId;

const reads: ThingReads = {
  task: async () => undefined,
  ask: async ref =>
    ({
      A3: { type: 'choice', from: LEAD, about: { kind: 'task', ref: 'F1' } },
      A4: { type: 'choice', from: LEAD, about: { kind: 'machine' } },
      A5: { type: 'choice', from: LEAD, about: { kind: 'machine' } },
      A7: { type: 'topic', from: LEAD, about: { kind: 'machine' } },
      A8: { type: 'topic', from: LEAD, about: { kind: 'machine' } },
    })[ref as string] as never,
  itemTasks: async ref => (ref === ('A4' as never) ? ['F1', 'F2'] : []),
  mayTouch: () => true,
};
const names = () => {
  const kept = new Map<string, Mark>([
    ['F1', { contexts: [orders], crossings: [{ context: 'Stock', why: 'needs the free amount' }], topic: 'A7' }],
    ['F2', { contexts: [stock], crossings: [], topic: 'A7' }],
    ['A5', { contexts: [orders, stock, payments], crossings: [] }],
    ['A8', { contexts: [payments], crossings: [] }],
  ]);
  const book = new MarkBook({ all: async () => kept, write: async () => undefined, remove: async () => undefined });
  return ulNames(new Things(reads, book), book).names;
};

describe('the names of the contexts a text stands in, for UL', () => {
  test('a task gives its own mark, letter for letter, and none when it has none', async () => {
    const ask = names();
    expect(await ask({ kind: 'task', id: 'F1' })).toEqual(['Orders']);
    expect(await ask({ kind: 'task', id: 'F9' })).toEqual([]);
  });

  test('an item gives its own mark, else that of the tasks it is about, else none', async () => {
    const ask = names();
    expect(await ask({ kind: 'item', id: 'A5' })).toEqual(['Orders', 'Stock']);
    expect(await ask({ kind: 'item', id: 'A3' })).toEqual(['Orders']);
    expect(await ask({ kind: 'item', id: 'A4' })).toEqual(['Orders', 'Stock']);
    expect(await ask({ kind: 'item', id: 'A99' })).toEqual([]);
  });

  test('a topic gives only the mark of its OWN: a topic of marked tasks and no mark of its own gives none', async () => {
    const ask = names();
    expect(await ask({ kind: 'topic', id: 'A8' })).toEqual(['Payments']);
    expect(await ask({ kind: 'topic', id: 'A7' })).toEqual([]);
  });

  test('never more names than the hook takes', async () => {
    expect(MAX_SPACE_NAMES).toBeGreaterThanOrEqual(2);
    expect((await names()({ kind: 'item', id: 'A5' })).length).toBeLessThanOrEqual(MAX_SPACE_NAMES);
  });
});
