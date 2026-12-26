import { afterAll, expect, test } from 'bun:test';
import { planRange } from '../../../../daemon/find/plans.ts';
import { parseFindQuery } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());
const NOW = '2030-01-01T00:00:00.000Z';

const topics = new TopicsService({
  store: rig.store(),
  asks: rig.service(),
  clock: { now: () => new Date().toISOString() },
  publish: { changed: () => undefined },
  activity: () => 'unavailable',
});
const topic = await topics.createTopic(
  'asks',
  { topic: { title: 'Shop', premise: 'The made-up shop.', tabs: [] }, urgency: 1 },
  { requestId: 'topic', by: 'host' },
);
let raised = 0;
const ask = async (tasks: readonly string[]): Promise<string> => {
  raised += 1;
  const agenda = {
    title: `question ${String(raised)}`,
    topic: topic.id,
    premise: 'It waits.',
    context: '',
    whereWeAre: 'Waiting.',
    rounds: [{ action: { type: 'got-it' as const }, after: 'It is put away.' }],
    links: { tasks: [...tasks], artifacts: [] },
  };
  const meta = { requestId: `ask-${String(raised)}`, by: 'host' as const };
  return (await topics.createAgenda('asks', { agenda, urgency: 1 }, meta)).id;
};
const change = async (sql: string, ...params: readonly unknown[]): Promise<void> => {
  await rig.store().writeIndex([{ sql, params: [...params] }]);
};
const body = async (id: string, text: string): Promise<void> =>
  await change('UPDATE ask_objects SET body_json = ? WHERE ask_id = ?', text, Number(id.slice(1)));
const about = async (tasks: readonly string[], limit = 100) => {
  const page = await rig.service().waitingAbout('asks', tasks, limit);
  return { ids: page.rows.map(row => String(row.id)), more: page.next !== null };
};

test('finds the open agendas that name one of the tasks, newest first, however many others wait on the owner', async () => {
  const oldest = await ask(['F900']);
  for (let at = 0; at < 120; at += 1) await ask([`F${String(1000 + at)}`]);
  const newest = await ask(['F7', 'F901']);
  expect(await about(['F900', 'F901'])).toEqual({ ids: [newest, oldest], more: false });
  // A whole id, never a part of one; and nothing for no task.
  expect((await about(['F90'])).ids).toEqual([]);
  expect((await about([])).ids).toEqual([]);
});

test('a document that is broken, or has no list of tasks, takes nothing from the others', async () => {
  const [mine, broken, bare, word] = [await ask(['F20']), await ask(['F20']), await ask(['F20']), await ask(['F20'])];
  await body(broken, '{"links":{"tasks":["F20"');
  await body(bare, '{"rounds":[]}');
  await body(word, '{"links":"F20"}');
  expect(await about(['F20'])).toEqual({ ids: [mine], more: false });
});

test('only what waits on the owner now: not one put on Later, one that is the ferret’s turn, or one that is over', async () => {
  const [mine, later, past, turn, over] = [
    await ask(['F30']),
    await ask(['F30']),
    await ask(['F30']),
    await ask(['F30']),
    await ask(['F30']),
  ];
  const at = (id: string): number => Number(id.slice(1));
  await change('UPDATE asks SET snoozed_until = ? WHERE id = ?', '2999-01-01T00:00:00.000Z', at(later));
  await change('UPDATE asks SET snoozed_until = ? WHERE id = ?', '2001-01-01T00:00:00.000Z', at(past));
  await change("UPDATE asks SET waiting = 'ferret' WHERE id = ?", at(turn));
  await change("UPDATE asks SET state = 'answered' WHERE id = ?", at(over));
  expect((await about(['F30'])).ids).toEqual([past, mine]);
});

test('takes one more than it gives, so "more" is true at the 101st and not at the 100th', async () => {
  const ids: string[] = [];
  for (let at = 0; at < 100; at += 1) ids.push(await ask(['F40']));
  expect(await about(['F40'])).toEqual({ ids: ids.toReversed(), more: false });
  ids.push(await ask(['F40']));
  // The hundred newest, and the oldest is the one that is only said.
  expect(await about(['F40'])).toEqual({ ids: ids.slice(1).toReversed(), more: true });
});

test('walks the open range by its index and takes each document by its id; only the two JSON lists are read through', async () => {
  const query = parseFindQuery({ type: ['agenda'], in: 'me', sort: '-at', limit: 100 });
  for (const after of [undefined, { urgency: 1, at: NOW, id: 5 }]) {
    const plan = planRange(query, 'open', 'asks', NOW, after, 20, ['F1']);
    const read = await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${plan.sql}`, plan.params);
    if (!read.ok) throw new Error(`explain failed: ${read.error.kind}`);
    const lines = read.value.map(row => row.detail);
    // By name: a SCAN of `asks` or `ask_objects` stays red, as in explain.test.ts.
    const scans = lines.filter(line => /^SCAN /u.test(line));
    expect(scans.filter(line => !/^SCAN (linked|json_each) .*VIRTUAL TABLE/u.test(line))).toEqual([]);
    expect(lines.some(line => /^SEARCH asks USING INDEX asks_state_at/u.test(line))).toBe(true);
    expect(lines.some(line => /^SEARCH o USING INTEGER PRIMARY KEY/u.test(line))).toBe(true);
    expect(lines.filter(line => /TEMP B-TREE/u.test(line))).toEqual([]);
  }
});
