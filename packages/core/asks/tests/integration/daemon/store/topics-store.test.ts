import { afterAll, expect, test } from 'bun:test';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { planAgendasOf, planDueTopics, planObject } from '../../../../daemon/lib/topics/statements.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());

const planOf = async (sql: string, params: readonly unknown[]): Promise<string[]> => {
  const answered = await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
  if (!answered.ok) throw new Error(`explain failed: ${answered.error.kind}`);
  return answered.value.map(row => row.detail);
};
/** A full table scan reads every row of a table; a walk of an index range is the bound these queries have. */
const scans = (plan: readonly string[]): string[] =>
  plan.filter(
    line => /^SCAN (?!\(subquery|.*subquery)/u.test(line) && !/^SCAN [a-z_]+ USING (COVERING )?INDEX/u.test(line),
  );

test('the two objects’ reads and the pruning walk only indexes', async () => {
  const shapes = [
    planObject(1),
    planAgendasOf(1, undefined, 50),
    planAgendasOf(1, 'open', 50),
    planAgendasOf(1, 'closed', 21, 9),
    planAgendasOf(1, 'answered', 21, 9),
    planDueTopics('2999-01-01T00:00:00.000Z', 100),
    // the guard inside the archive write: is any agenda of this topic open
    {
      sql: "SELECT 1 FROM ask_objects c INDEXED BY ask_objects_topic JOIN asks a ON a.id = c.ask_id WHERE c.topic_id = ? AND a.state = 'open'",
      params: [1],
    },
  ];
  for (const shape of shapes) expect(scans(await planOf(shape.sql, shape.params as unknown[]))).toEqual([]);
  expect((await planOf(planAgendasOf(1, 'open', 50).sql, [1, 'open', 50])).join('\n')).toContain('ask_objects_topic');
  expect((await planOf(planDueTopics('x', 1).sql, ['x', 1])).join('\n')).toContain('asks_topics');
});

test('a topic, its agendas and their thread are on disk: they are all still there after the daemon restarts', async () => {
  const make = () =>
    new TopicsService({
      store: rig.store(),
      asks: rig.service(),
      clock: { now: () => new Date().toISOString() },
      publish: { changed: () => undefined },
      activity: () => 'unavailable',
    });
  const before = make();
  const topic = await before.createTopic(
    'asks',
    {
      topic: {
        title: 'T',
        premise: 'P',
        context: '',
        autonomy: 'own',
        pinned: [{ id: 'idea', text: 'Keep it' }],
        tabs: [{ id: 'a', title: 'A', type: 'status', body: 'ok' }],
      },
      urgency: 1,
    },
    { requestId: 't1', by: 'host' },
  );
  const old = await before.createTopic(
    'asks',
    { topic: { title: 'Old', premise: 'P', tabs: [] } },
    { requestId: 'old-topic', by: 'host' },
  );
  await rig.store().writeIndex([
    {
      sql: 'UPDATE ask_objects SET body_json = ? WHERE ask_id = ?',
      params: [JSON.stringify({ tabs: [] }), Number(old.id.slice(1))],
    },
  ]);
  const agenda = await before.createAgenda(
    'asks',
    {
      agenda: {
        title: 'A',
        topic: topic.id,
        premise: 'P',
        context: '',
        whereWeAre: 'W',
        rounds: [{ action: { type: 'got-it' }, after: 'Done.' }],
        links: { tasks: ['F1'], artifacts: [] },
      },
      urgency: 2,
    },
    { requestId: 't2', by: 'host' },
  );
  await rig.restart();
  const after = make();
  expect((await after.readTopic(topic.id, { existing: false }))?.topic.tabs).toEqual([
    { id: 'a', title: 'A', type: 'status', body: 'ok' },
  ]);
  expect((await after.readTopic(topic.id, { existing: false }))?.topic).toMatchObject({
    autonomy: 'own',
    pinned: [{ id: 'idea', text: 'Keep it' }],
  });
  const oldRead = await after.readTopic(old.id, { existing: false });
  expect(oldRead?.topic.pinned).toEqual([]);
  expect(oldRead?.topic).not.toHaveProperty('autonomy');
  const read = await after.readAgenda(agenda.id, { existing: false });
  expect(read).toMatchObject({ topic: topic.id, state: 'open', agenda: { links: { tasks: ['F1'] } } });
  expect(await after.agendas(topic.id, 'open')).toMatchObject({ agendas: [{ id: agenda.id, urgency: 2 }] });
});
