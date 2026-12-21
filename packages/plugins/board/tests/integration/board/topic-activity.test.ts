/**
 * What Board tells Asks about a topic (`topic.activity:board`): how many tasks still run on it, read on the real store by the ask id
 * alone. A topic is stored on a top task and a child inherits it, so an open child of a closed top task still runs on it; a closed,
 * dropped or archived task does not; a read that fails throws, so Asks keeps the topic.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import { OPEN_ON_TOPIC_SQL, boardTopicActivity } from '../../../daemon/adapters/topic-activity.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const open = async (): Promise<BoardDbRig> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  return rig;
};

const put = async (
  rig: BoardDbRig,
  id: string,
  topic: { ferret: string; id: string } | undefined,
  parent?: string,
): Promise<void> => {
  await rig.store.write(id as TaskId, async () => ({
    task: {
      ...workTask({ stage: 'work', ...(topic === undefined ? {} : { topic }) }),
      id: id as TaskId,
      ...(parent === undefined ? {} : { parent: { id: parent } }),
    } as never,
    result: null,
  }));
};
const sql = async (rig: BoardDbRig, text: string): Promise<void> => {
  const done = await rig.db.mutate({
    request: { caller: 'test', requestId: `r-${text}`, digest: 'x', result: '{}' },
    statements: [{ sql: text, params: [] }],
  });
  should(done.ok).equal(true);
};

describe('what runs on a topic', () => {
  it('should count the open tasks whose top task names it, and no others', async () => {
    const rig = await open();
    const activity = boardTopicActivity(rig.db);
    should(await activity.runningOn('A7')).equal(0);
    await put(rig, 'F1', { ferret: 'lead', id: 'A7' });
    await put(rig, 'F2', { ferret: 'lead', id: 'A7' });
    await put(rig, 'F3', { ferret: 'lead', id: 'A8' });
    should(await activity.runningOn('A7')).equal(2);
    should(await activity.runningOn('A8')).equal(1);
    should(await activity.runningOn('A70')).equal(0);
  });

  it('should count by the ask id whichever ferret wrote the topic key', async () => {
    const rig = await open();
    await put(rig, 'F1', { ferret: 'some/other-ferret', id: 'A7' });
    should(await boardTopicActivity(rig.db).runningOn('A7')).equal(1);
  });

  it('should count an open child of a closed top task: the child holds its top task’s topic', async () => {
    const rig = await open();
    await put(rig, 'F1', { ferret: 'lead', id: 'A78' });
    await put(rig, 'F2', undefined, 'F1');
    await put(rig, 'F3', undefined, 'F2');
    await sql(rig, "UPDATE tasks SET category = 'closed' WHERE id = 'F1'");
    should(await boardTopicActivity(rig.db).runningOn('A78')).equal(2);
    await sql(rig, "UPDATE tasks SET archived_at = '2026-12-01T00:00:00.000Z' WHERE id = 'F1'");
    should(await boardTopicActivity(rig.db).runningOn('A78')).equal(2);
  });

  it('should not count a task that is closed, dropped or archived', async () => {
    const rig = await open();
    const activity = boardTopicActivity(rig.db);
    await put(rig, 'F1', { ferret: 'lead', id: 'A7' });
    await put(rig, 'F2', { ferret: 'lead', id: 'A7' });
    await put(rig, 'F3', { ferret: 'lead', id: 'A7' });
    await sql(rig, "UPDATE tasks SET category = 'closed' WHERE id = 'F1'");
    await sql(rig, "UPDATE tasks SET dropped = 1 WHERE id = 'F2'");
    should(await activity.runningOn('A7')).equal(1);
    await sql(rig, "UPDATE tasks SET archived_at = '2026-12-01T00:00:00.000Z' WHERE id = 'F3'");
    should(await activity.runningOn('A7')).equal(0);
  });

  it('should find the top tasks by tasks_topic_ask and the children by tasks_parent, never walk the table', async () => {
    const rig = await open();
    const plan = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${OPEN_ON_TOPIC_SQL}`, ['A7', '[]']);
    const text = plan.ok ? plan.value.map(row => row.detail).join('\n') : '';
    should(text).containEql('tasks_topic_ask');
    should(text).containEql('tasks_parent');
  });

  it('should count a task whose watch is active even when its card is closed, dropped or archived', async () => {
    const rig = await open();
    const activity = boardTopicActivity(rig.db);
    await put(rig, 'F1', { ferret: 'lead', id: 'A7' });
    await put(rig, 'F2', undefined, 'F1');
    await put(rig, 'F3', undefined, 'F1');
    await put(rig, 'F4', undefined, 'F1');
    await sql(rig, "UPDATE tasks SET category = 'closed' WHERE id = 'F1'");
    await sql(rig, "UPDATE tasks SET category = 'closed' WHERE id = 'F2'");
    await sql(rig, "UPDATE tasks SET dropped = 1 WHERE id = 'F3'");
    await sql(rig, "UPDATE tasks SET archived_at = '2026-12-01T00:00:00.000Z' WHERE id = 'F4'");
    should(await activity.runningOn('A7')).equal(0);
    should(await activity.runningOn('A7', ['F2'])).equal(1);
    should(await activity.runningOn('A7', ['F1', 'F3', 'F4'])).equal(3);
  });

  it('should count a watched task once, however open it is', async () => {
    const rig = await open();
    await put(rig, 'F1', { ferret: 'lead', id: 'A7' });
    await put(rig, 'F2', undefined, 'F1');
    should(await boardTopicActivity(rig.db).runningOn('A7', ['F1', 'F2', 'F2'])).equal(2);
  });

  it('should not count a watch on a task that is not in the topic’s tree', async () => {
    const rig = await open();
    const activity = boardTopicActivity(rig.db);
    await put(rig, 'F1', { ferret: 'lead', id: 'A7' });
    await put(rig, 'F2', { ferret: 'lead', id: 'A8' });
    await put(rig, 'F3', undefined);
    await sql(rig, "UPDATE tasks SET category = 'closed' WHERE id IN ('F1', 'F2', 'F3')");
    should(await activity.runningOn('A7', ['F2', 'F3', 'F404'])).equal(0);
    should(await activity.runningOn('A8', ['F2', 'F3', 'F404'])).equal(1);
  });

  it('should throw when the board cannot answer, so the topic is kept', async () => {
    const failing = boardTopicActivity({ read: async () => ({ ok: false, error: { kind: 'timeout' } }) as never });
    await should(failing.runningOn('A7')).rejectedWith(/could not count the tasks on A7: timeout/u);
  });
});
