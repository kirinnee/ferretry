/**
 * JOINING AGENDA ITEMS LOSES NOTHING OF THE OWNER'S: over the made-up store with every shape (`tests/support/owner-words/`), each table dumped whole before the
 * join, after it and after its Undo. After a join every answer, word, link and tab still stands somewhere; after the Undo nothing differs but what is
 * named here, line by line.
 */
import { describe, expect, test } from 'bun:test';
import { TopicsService } from '../../../../../core/asks/daemon/lib/topics/service.ts';
import { compareDumps, type Difference, ownersWordsKept } from '../../support/owner-words/compare.ts';
import type { Dump } from '../../support/owner-words/dump.ts';
import { type OwnerWordsWorld, ownerWordsWorld } from '../../support/owner-words/store.ts';

/** A store of its own for each story: an item keeps its newest 20 versions whole, and many joins into one item would cut its first ones to their words. */
const withStore = async (story: (world: OwnerWordsWorld, topics: TopicsService) => Promise<void>): Promise<void> => {
  const world = await ownerWordsWorld();
  let tick = 0;
  const topics = new TopicsService({
    store: world.asks.rig.store(),
    asks: world.asks.rig.service(),
    clock: {
      now: () => {
        tick += 1_000;
        return new Date(Date.UTC(2027, 0, 2) + tick).toISOString();
      },
    },
    publish: { changed: () => undefined },
    activity: (() => 'unavailable') as never,
  });
  try {
    await story(world, topics);
  } finally {
    await world.dispose();
  }
};

/** What an Undo leaves behind on purpose, and why. */
const MEANT: readonly { readonly table: string; readonly why: string; readonly is: (each: Difference) => boolean }[] = [
  {
    table: 'asks',
    why: 'a version only goes up: a page read before must not write over it',
    is: each => each.column === 'version',
  },
  { table: 'ask_objects', why: 'when the other item was last written', is: each => each.column === 'updated_at' },
  {
    table: 'ask_versions',
    why: 'the other item keeps the versions it had with and without the tab',
    is: each => each.kind === 'row-new',
  },
  { table: 'requests', why: 'the receipt of each write', is: each => each.kind === 'row-new' },
  {
    table: 'changes',
    why: 'the store’s own line for each change, which open pages read',
    is: each => each.kind === 'row-new',
  },
  { table: 'meta', why: 'how many receipts the store holds', is: each => each.row?.startsWith('held') === true },
  { table: 'sqlite_sequence', why: 'the counter of those lines', is: () => true },
];
/** What differs and is not meant; copies of words (the search index) are left to their own tests. */
const strange = (before: Dump, after: Dump): readonly string[] =>
  compareDumps(before, after)
    .filter(each => after[each.store]?.[each.table]?.derived !== true)
    .filter(each => !MEANT.some(meant => meant.table === each.table && meant.is(each)))
    .map(each => [each.kind, each.table, each.row, each.column, each.before, each.after].join(' ').slice(0, 200));

const ITEMS = [
  'answeredChoice',
  'answeredForm',
  'answeredWords',
  'request',
  'plan',
  'hera',
  'helper',
  'beforeTopicsAnswered',
  'beforeTopicsOpen',
  'plainYesNo',
  'plainForm',
  'big',
] as const;

describe('no word of the owner is gone, and an Undo gives everything back', () => {
  for (const name of ITEMS)
    test(`the item "${name}" of the store, joined into an open one and taken back`, async () => {
      await withStore(async (world, topics) => {
        const { open, [name]: from } = world.ids.items;
        const before = await world.dump();
        const done = await topics
          .joinItems('host', open as never, { from: [from as never] })
          .catch((error: Error) => error.message);
        const after = await world.dump();
        expect(ownersWordsKept(before, after)).toEqual([]);
        if (typeof done === 'string') {
          // The older kinds of asks are no agenda items: told so, and nothing is written.
          expect(done).toContain('is no agenda item');
          expect(strange(before, after)).toEqual([]);
          return;
        }
        await topics.unjoinItem('host', from as never);
        const back = await world.dump();
        expect(ownersWordsKept(before, back)).toEqual([]);
        expect(strange(before, back)).toEqual([]);
      });
    }, 60_000);

  test('two items in one, taken back in both orders, and a chain of two', async () => {
    await withStore(async (world, topics) => {
      const { open, answeredChoice, answeredForm } = world.ids.items;
      const join = async (into: string, from: string) =>
        expect(await topics.joinItems('host', into as never, { from: [from as never] })).toMatchObject({
          joined: [from],
        });
      const undo = async (id: string) => await topics.unjoinItem('host', id as never);
      const before = await world.dump();
      for (const order of [
        [answeredChoice, answeredForm],
        [answeredForm, answeredChoice],
      ]) {
        await join(open, answeredChoice);
        await join(open, answeredForm);
        expect(ownersWordsKept(before, await world.dump())).toEqual([]);
        for (const id of order) await undo(id);
        expect(strange(before, await world.dump())).toEqual([]);
      }
      await join(answeredChoice, answeredForm);
      await join(open, answeredChoice);
      expect(ownersWordsKept(before, await world.dump())).toEqual([]);
      await undo(answeredChoice);
      await undo(answeredForm);
      const back = await world.dump();
      expect(ownersWordsKept(before, back)).toEqual([]);
      expect(strange(before, back)).toEqual([]);
    });
  }, 60_000);
});
