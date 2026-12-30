/**
 * JOINING AGENDA ITEMS LOSES NOTHING OF THE OWNER'S: over the made-up store with every shape (`tests/support/owner-words/`), each table dumped whole before the
 * join, after it and after its Undo. After a join every answer, word, link and tab still stands somewhere; after the Undo nothing differs but what is
 * named here, line by line.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { TopicsService } from '../../../../../core/asks/daemon/lib/topics/service.ts';
import { compareDumps, type Difference, ownersWordsKept } from '../../support/owner-words/compare.ts';
import type { Dump } from '../../support/owner-words/dump.ts';
import { type OwnerWordsWorld, ownerWordsWorld } from '../../support/owner-words/store.ts';

let world: OwnerWordsWorld;
let topics: TopicsService;
let tick = 0;
beforeAll(async () => {
  world = await ownerWordsWorld();
  topics = new TopicsService({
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
}, 120_000);
afterAll(async () => await world?.dispose());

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
];
/** What differs and is not meant; copies of words (the search index) are left to their own tests. */
const strange = (before: Dump, after: Dump): readonly string[] =>
  compareDumps(before, after)
    .filter(each => after[each.store]?.[each.table]?.derived !== true)
    .filter(each => !MEANT.some(meant => meant.table === each.table && meant.is(each)))
    .map(each => [each.kind, each.table, each.row, each.column, each.before, each.after].join(' ').slice(0, 200));

const join = async (into: string, from: string) =>
  await topics.joinItems('host', into as never, { from: [from as never] });
const undo = async (id: string) => await topics.unjoinItem('host', id as never);

describe('no word of the owner is gone, and an Undo gives everything back', () => {
  test('each item of the store, joined into an open one and taken back', async () => {
    const { request, plan, ...others } = world.ids.items;
    let closed = 0;
    for (const [name, from] of Object.entries({ request, plan, ...others })) {
      if (from === others.open) continue;
      const before = await world.dump();
      const done = await join(others.open, from).catch((error: Error) => error.message);
      if (typeof done === 'string') {
        // The older kinds of asks are no agenda items: told so, and nothing is written.
        expect(done, name).toContain('is no agenda item');
        expect(strange(before, await world.dump()), name).toEqual([]);
        continue;
      }
      closed += done.joined.length;
      expect(ownersWordsKept(before, await world.dump()), name).toEqual([]);
      await undo(from);
      const back = await world.dump();
      expect(ownersWordsKept(before, back), name).toEqual([]);
      expect(strange(before, back), name).toEqual([]);
    }
    expect(closed).toBeGreaterThan(2);
  }, 240_000);

  test('two items in one, taken back in both orders, and a chain of two', async () => {
    const { open, answeredChoice, answeredForm } = world.ids.items;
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
  }, 240_000);
});
