/**
 * What a join of topics does to the owner's words, proved on the made-up store with every shape (`tests/support/owner-words/`): after a join
 * and after its Undo no text of the owner's (answers, words, links, tabs, pinned words) stands fewer times than before, whichever order the
 * joins are taken back in and through a chain of two; and what differs after the Undo is named line by line.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { type Difference, compareDumps, ownersWordsKept } from '../../support/owner-words/compare.ts';
import type { Dump } from '../../support/owner-words/dump.ts';
import { type OwnerWordsWorld, ownerWordsWorld } from '../../support/owner-words/store.ts';

let world: OwnerWordsWorld | undefined;
afterEach(async () => {
  await world?.dispose();
  world = undefined;
});

const OWNER = 'host';
const asId = (id: string) => id as never;
const number = (id: string): number => Number(id.slice(1));

/** The stored document of one ask in a dump. */
const documentOf = (
  dump: Dump,
  id: string,
): { autonomy?: string; pinned?: unknown[]; tabs?: { id: string; body: string }[] } =>
  JSON.parse(String(dump.asks?.ask_objects?.rows[String(number(id))]?.body_json));
const topicOfItem = (dump: Dump, id: string): unknown => dump.asks?.ask_objects?.rows[String(number(id))]?.topic_id;

const made = async (): Promise<{ world: OwnerWordsWorld; before: Dump }> => {
  world = await ownerWordsWorld();
  return { world, before: await world.dump() };
};
/**
 * What may differ after a join and its Undo, named: the clock of a row (`updated_at`), the history rows of the versions the two writes made and the
 * fact left on the last words row of the joined topic, the version counter of the rows written, and the program's own logs and counters.
 * Everything else — a state, a closing time, the words (`wording`), a document, an answer, a link, a tab, a topic of an item — must be as before.
 */
const NAMED: readonly { readonly name: string; readonly is: (difference: Difference) => boolean }[] = [
  { name: 'the clock of a row', is: d => d.kind === 'changed' && d.column === 'updated_at' },
  { name: 'the history rows of the versions written', is: d => d.kind === 'row-new' && d.table === 'ask_versions' },
  {
    name: 'the fact on the last words row of the joined topic',
    is: d => d.kind === 'changed' && d.table === 'ask_versions' && d.column === 'content_json',
  },
  {
    name: 'the version counter of a row written',
    is: d => d.kind === 'changed' && d.table === 'asks' && d.column === 'version',
  },
  { name: 'the search index to refresh', is: d => d.table === 'asks_fts_dirty' },
  {
    name: 'the log of changes, of requests and the counters',
    is: d => ['changes', 'requests', 'meta', 'sqlite_sequence'].includes(d.table),
  },
];
/** The lines of what differs that no name above explains. */
const unexplained = (before: Dump, after: Dump): string[] =>
  compareDumps(before, after)
    .filter(difference => !NAMED.some(named => named.is(difference)))
    .map(difference => `${difference.table} row ${difference.row ?? ''} ${difference.column ?? difference.kind}`);

const kept = (before: Dump, after: Dump): string[] => ownersWordsKept(before, after).map(missing => missing.says);

describe('a join of topics loses no word of the owner’s, and its Undo gives everything back', () => {
  test('two topics joined into one and taken back in either order', async () => {
    for (const order of ['first-first', 'last-first'] as const) {
      const { world: w, before } = await made();
      const { topics } = w.asks;
      const { kitchen, fence, compost } = w.ids.topics;
      await topics.joinTopics(OWNER, asId(kitchen), { from: [asId(fence), asId(compost)] });
      const during = await w.dump();
      expect(kept(before, during)).toEqual([]);
      // Every item of the joined topics now stands on the target; the words of the target are its own, and the pins stay with their topic.
      expect(documentOf(during, fence).pinned).toEqual(documentOf(before, fence).pinned);
      const undo = order === 'first-first' ? [fence, compost] : [compost, fence];
      for (const id of undo) await topics.unjoinTopic(OWNER, asId(id));
      const after = await w.dump();
      expect(kept(before, after)).toEqual([]);
      expect(documentOf(after, kitchen).autonomy).toBe(documentOf(before, kitchen).autonomy);
      expect(documentOf(after, kitchen).pinned).toEqual(documentOf(before, kitchen).pinned);
      expect(documentOf(after, kitchen).tabs).toEqual(documentOf(before, kitchen).tabs);
      for (const item of Object.values(w.ids.items)) expect(topicOfItem(after, item)).toBe(topicOfItem(before, item));
      expect(unexplained(before, after)).toEqual([]);
      await w.dispose();
      world = undefined;
    }
  }, 240_000);

  test('a chain of two: the first topic into the second, the second into the owner’s own topic, then taken back from the end', async () => {
    const { world: w, before } = await made();
    const { topics } = w.asks;
    const { garden, kitchen, fence } = w.ids.topics;
    await topics.joinTopics(OWNER, asId(kitchen), { from: [asId(fence)] });
    await topics.joinTopics(OWNER, asId(garden), { from: [asId(kitchen)] });
    const during = await w.dump();
    expect(kept(before, during)).toEqual([]);
    // The owner's own topic: his word and his pinned words are as he left them, and no word is cut from its 400,000 characters.
    expect(documentOf(during, garden).pinned).toEqual(documentOf(before, garden).pinned);
    expect(documentOf(during, garden).autonomy === 'own' || documentOf(during, garden).autonomy === 'ask').toBe(true);
    expect(await topics.topicEnd(number(fence))).toBe(number(garden));
    // The first Undo waits for the second.
    await expect(topics.unjoinTopic(OWNER, asId(fence))).rejects.toThrow('first');
    await topics.unjoinTopic(OWNER, asId(kitchen));
    expect(kept(before, await w.dump())).toEqual([]);
    await topics.unjoinTopic(OWNER, asId(fence));
    const after = await w.dump();
    expect(kept(before, after)).toEqual([]);
    expect(documentOf(after, garden).autonomy).toBe(documentOf(before, garden).autonomy);
    expect(documentOf(after, garden).pinned).toEqual(documentOf(before, garden).pinned);
    expect(documentOf(after, garden).tabs).toEqual(documentOf(before, garden).tabs);
    expect(unexplained(before, after)).toEqual([]);
  }, 240_000);
});
