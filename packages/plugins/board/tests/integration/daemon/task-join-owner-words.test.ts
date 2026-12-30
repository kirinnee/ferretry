/** Nothing of the owner's is lost by joining tasks, or by taking it back in any order: every table of a store that holds every shape, before and after. */
import { expect, setDefaultTimeout, test } from 'bun:test';
import { compareDumps, describe as inWords, ownersWordsKept } from '../../support/owner-words/compare.ts';
import type { Dump } from '../../support/owner-words/dump.ts';
import { type OwnerWordsWorld, ownerWordsWorld } from '../../support/owner-words/store.ts';
import { as } from './harness.ts';

setDefaultTimeout(180_000);

/** What a join and its undo add for good: their lines in the stories, the requests answered, the feed, and the record that says it was taken back. */
const adds = (line: string): boolean =>
  /^board\.(?:card_events|requests|changes|outbox)\b/u.test(line) ||
  /^board\.card_links row joined:\S+ is new/u.test(line);
/** What a task's row says of its own story: how often it was written, when last, and the facts counted from the story. */
const ofStory = (store: string, table: string, column: string): boolean =>
  store === 'board' && table === 'tasks' && ['version', 'updated_at'].includes(column);

const withoutFacts = (dump: Dump): Dump => {
  const next = structuredClone(dump) as Record<
    string,
    Record<string, { rows: Record<string, Record<string, unknown>> }>
  >;
  for (const row of Object.values(next.board?.tasks?.rows ?? {})) {
    const { facts: _facts, ...body } = JSON.parse(String(row.body)) as Record<string, unknown>;
    row.body = JSON.stringify(body);
  }
  return next as unknown as Dump;
};
/** What differs, but for the search index and the counter of its rows: copies, made anew by themselves. */
const left = (before: Dump, after: Dump): readonly string[] =>
  compareDumps(withoutFacts(before), withoutFacts(after), { ignore: ofStory })
    .map(each => inWords(each, { before, after }))
    .filter(line => !adds(line) && !/^board\.(?:sqlite_sequence|tasks_fts\w*)\b/u.test(line));

const post = async (w: OwnerWordsWorld, path: string, body: object): Promise<void> => {
  const answer = await w.board.host.request('POST', `/v1/board/tasks/${path}`, { body, headers: as('owner') });
  expect(answer.status === 200 ? 'ok' : answer.body).toBe('ok');
};

test.each([
  ['the first one first', [0, 1, 2, 3]],
  ['the last one first', [3, 2, 1, 0]],
])('all of them into one, and each taken back, %s', async (_name, order) => {
  const w = await ownerWordsWorld();
  const { lead, part, waiting, dropped, done, other } = w.ids.tasks;
  const from = [part, waiting, dropped, done];
  const before = await w.dump();

  await post(w, `${lead}/merge`, { from, why: 'one thing' });
  const joined = await w.dump();
  expect(ownersWordsKept(before, joined)).toEqual([]);
  // Asks is not written by it, but for the questions of the Board about a plan, which this store has none of open on these.
  expect(compareDumps({ asks: before.asks ?? {} }, { asks: joined.asks ?? {} })).toEqual([]);

  for (const at of order) {
    await post(w, `${String(from[at])}/merge/undo`, {});
    expect(ownersWordsKept(before, await w.dump())).toEqual([]);
  }
  expect(left(before, await w.dump())).toEqual([]);

  // Along a way of two, over two projects, as only the owner may.
  await post(w, `${lead}/merge`, { from: [part], why: 'one thing' });
  await post(w, `${other}/merge`, { from: [lead], why: 'one thing' });
  expect(ownersWordsKept(before, await w.dump())).toEqual([]);
  await post(w, `${lead}/merge/undo`, {});
  await post(w, `${part}/merge/undo`, {});
  expect(left(before, await w.dump())).toEqual([]);
  await w.dispose();
});
