/**
 * JOINING AGENDA ITEMS LOSES NOTHING OF THE OWNER'S: over the made-up store with every shape (`tests/support/owner-words/`), each table dumped whole before the
 * join, after it and after its Undo. After a join every answer, word, link and tab still stands somewhere; after the Undo nothing differs but what is
 * named here, line by line.
 */
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import { OwnerAnswers } from '../../../daemon/adapters/owner-answers.ts';
import { compareDumps, type Difference, ownersWordsKept } from '../../support/owner-words/compare.ts';
import type { Dump } from '../../support/owner-words/dump.ts';
import { type OwnerWordsWorld, ownerWordsWorld } from '../../support/owner-words/store.ts';
import { workTask } from '../../support/work.ts';

/** A store of its own for each story: an item keeps its newest 20 versions whole, and many joins into one item would cut its first ones to their words. */
const withStore = async (
  story: (world: OwnerWordsWorld, topics: OwnerWordsWorld['asks']['topics']) => Promise<void>,
): Promise<void> => {
  const world = await ownerWordsWorld();
  try {
    await story(world, world.asks.topics);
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

describe('a word of the owner counts for no other work after a join (the Board reads it from the real store)', () => {
  const BUILD = 'just build it, no plan';
  const FERRET = 'word-lead';
  const PICK = {
    type: 'choice',
    options: [
      { id: 'red', label: 'Red' },
      { id: 'blue', label: 'Blue' },
    ],
    recommended: 'red',
    why: 'It is nearer.',
  } as const;
  const by = (who: string) => ({ requestId: crypto.randomUUID(), by: who });
  const tools = (world: OwnerWordsWorld, topics: OwnerWordsWorld['asks']['topics']) => {
    const asks = new Proxy(world.asks.rig.service().view('board'), {
      get: (target, name) => {
        if (name === 'readAgenda') return (id: never) => topics.readAgenda(id, { existing: false });
        const member = Reflect.get(target, name) as unknown;
        return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
      },
    }) as AsksApiV2;
    const read = async (id: string) => {
      const found = await topics.readAgenda(id as never, { existing: false });
      if (found === undefined) throw new Error('no item');
      return found;
    };
    return {
      read,
      counted: async (topic: string, id: string) =>
        await new OwnerAnswers(asks).to(FERRET, {
          ...workTask({ stage: 'triage', topic: { ferret: FERRET, id: topic } }),
          id,
          createdAt: '2026-01-01T00:00:00.000Z',
        } as unknown as Task),
      topic: async (title: string) =>
        (
          await topics.createTopic(
            'asks',
            { topic: { title, premise: `${title}.`, tabs: [] } } as never,
            by(FERRET),
            undefined,
            { near: false },
          )
        ).id as string,
      item: async (topic: string, title: string, tasks: readonly string[]) =>
        (
          await topics.createAgenda(
            'asks',
            {
              agenda: {
                title,
                topic,
                premise: `${title}?`,
                context: '',
                whereWeAre: 'It waits.',
                rounds: [{ action: PICK, after: 'It goes on.' }],
                links: { tasks, artifacts: [] },
              },
              urgency: 1,
            } as never,
            by(FERRET),
            undefined,
            undefined,
            { near: false },
          )
        ).id as string,
      reply: async (id: string, text?: string) =>
        await topics.answerAgenda(
          'asks',
          id as never,
          {
            etag: (await read(id)).etag,
            reply: { type: 'choice', choice: 'red', ...(text === undefined ? {} : { text }) },
          } as never,
          by('host'),
        ),
      line: async (id: string, words: string) => await topics.addWords('asks', id as never, words, by('host')),
      join: async (into: string, from: string) =>
        await topics.joinItems(FERRET, into as never, { from: [from as never], why: 'one garden' }),
      undo: async (id: string) => await topics.unjoinItem(FERRET, id as never),
    };
  };

  test('said on an open item that names no task, on another topic: it opens nothing on the topic of the item it goes with', async () => {
    await withStore(async (world, topics) => {
      const t = tools(world, topics);
      const [here, there] = [await t.topic('Badge colour'), await t.topic('Fence paint')];
      const [into, from] = [await t.item(here, 'Which badge', ['F1']), await t.item(there, 'Which fence', [])];
      await t.reply(from, BUILD);
      const { etag, agenda } = await t.read(from);
      await topics.replaceAgenda(
        'asks',
        from as never,
        {
          etag,
          agenda: {
            title: agenda.title,
            topic: there,
            premise: agenda.premise,
            context: agenda.context,
            whereWeAre: 'One more colour came up.',
            rounds: [
              ...agenda.rounds.map(({ action, after }) => ({ action, after })),
              { action: PICK, after: 'And then.' },
            ],
            links: agenda.links,
          },
          stillTrue: ['premise', 'context'],
        } as never,
        by(FERRET),
      );
      expect((await t.read(from)).state).toBe('open');
      expect(await t.counted(there, 'F2')).toEqual(['Red', BUILD]);
      expect(await t.counted(here, 'F1')).toEqual([]);
      expect(await t.join(into, from)).toMatchObject({ open: [from] });
      expect(await t.counted(here, 'F1')).toEqual([]);
      expect(await t.counted(there, 'F2')).toEqual(['Red', BUILD]);
      await t.undo(from);
      expect(await t.counted(here, 'F1')).toEqual([]);
      expect(await t.counted(there, 'F2')).toEqual(['Red', BUILD]);
    });
  }, 60_000);

  test('said on the number of a joined item: it stands on the other as theirs and is no word about its task', async () => {
    await withStore(async (world, topics) => {
      const t = tools(world, topics);
      const [here, there] = [await t.topic('Badge colour'), await t.topic('Fence paint')];
      const [into, from] = [await t.item(here, 'Which badge', ['F1']), await t.item(there, 'Which fence', [])];
      await t.reply(from);
      await t.reply(into);
      expect(await t.join(into, from)).toMatchObject({ joined: [from] });
      await t.line(from, BUILD);
      const lines = (
        await world.asks.rig
          .service()
          .view('board')
          .child(into as never, 'messages')
      ).rows;
      expect(lines.map(line => line.text)).toContain(BUILD);
      expect(await t.counted(here, 'F1')).toEqual(['Red']);
      // What they say on the item itself counts as before.
      await t.line(into, 'make it small');
      expect(await t.counted(here, 'F1')).toEqual(['Red', 'make it small']);
      await t.undo(from);
      expect(await t.counted(here, 'F1')).toEqual(['Red', 'make it small']);
    });
  }, 60_000);
});
