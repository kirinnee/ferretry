/**
 * What Board tells Asks about a topic (`topic.activity:board`): how many of its tasks are still open, read on the real store
 * through `tasks_topic`. A closed, dropped or archived task no longer runs on it; a read that fails throws, so Asks keeps the topic.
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

const topic = { ferret: 'lead', id: 'A7' } as never;

describe('what runs on a topic', () => {
  it('should count the open tasks whose top task names it, and no others', async () => {
    // Arrange
    const rig = await open();
    const activity = boardTopicActivity(rig.db);
    should(await activity.runningOn(topic)).equal(0);
    await rig.store.write('F1' as TaskId, async () => ({
      task: workTask({ stage: 'work', topic: { ferret: 'lead', id: 'A7' } }),
      result: null,
    }));
    await rig.store.write('F2' as TaskId, async () => ({
      task: { ...workTask({ stage: 'work', topic: { ferret: 'lead', id: 'A7' } }), id: 'F2' as TaskId },
      result: null,
    }));
    await rig.store.write('F3' as TaskId, async () => ({
      task: { ...workTask({ stage: 'work', topic: { ferret: 'lead', id: 'A8' } }), id: 'F3' as TaskId },
      result: null,
    }));

    // Act
    const here = await activity.runningOn(topic);

    // Assert
    should(here).equal(2);
    should(await activity.runningOn({ ferret: 'lead', id: 'A8' } as never)).equal(1);
    should(await activity.runningOn({ ferret: 'other', id: 'A7' } as never)).equal(0);
  });

  it('should not count a task that is closed or dropped', async () => {
    // Arrange
    const rig = await open();
    const activity = boardTopicActivity(rig.db);
    await rig.store.write('F1' as TaskId, async () => ({
      task: workTask({ stage: 'work', topic: { ferret: 'lead', id: 'A7' } }),
      result: null,
    }));
    const closed = await rig.db.mutate({
      request: { caller: 'test', requestId: 'close-1', digest: 'x', result: '{}' },
      statements: [{ sql: "UPDATE tasks SET category = 'closed' WHERE id = 'F1'", params: [] }],
    });
    should(closed.ok).equal(true);

    // Act + Assert
    should(await activity.runningOn(topic)).equal(0);
  });

  it('should use tasks_topic, never walk the table', async () => {
    const rig = await open();
    const plan = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${OPEN_ON_TOPIC_SQL}`, ['lead/A7']);
    should(plan.ok && plan.value.map(row => row.detail).join('\n')).containEql('tasks_topic');
  });

  it('should throw when the board cannot answer, so the topic is kept', async () => {
    const failing = boardTopicActivity({ read: async () => ({ ok: false, error: { kind: 'timeout' } }) as never });
    await should(failing.runningOn(topic)).rejectedWith(/could not count/u);
  });
});
