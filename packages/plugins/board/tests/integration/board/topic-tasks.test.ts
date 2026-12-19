/**
 * The tasks of one topic, read on the real store (Work E16): the top tasks that name the ask and every task below them, in any lane,
 * by the ask id alone; an archived task is left out; the cap is the caller's; a failed read throws.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import { boardTopicTaskIds } from '../../../daemon/adapters/topic-tasks.ts';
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

const put = async (rig: BoardDbRig, id: string, topic: { ferret: string; id: string } | undefined, parent?: string) => {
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

describe('the tasks on a topic', () => {
  it('should list the top tasks that name it and their children, by the ask id alone', async () => {
    const rig = await open();
    await put(rig, 'F1', { ferret: 'lead', id: 'A7' });
    await put(rig, 'F2', undefined, 'F1');
    await put(rig, 'F3', undefined, 'F2');
    await put(rig, 'F4', { ferret: 'another/ferret', id: 'A7' });
    await put(rig, 'F5', { ferret: 'lead', id: 'A8' });
    await put(rig, 'F6', { ferret: 'lead', id: 'A70' });
    const ids = boardTopicTaskIds(rig.db);
    should(await ids.ids('A7', 50)).deepEqual(['F1', 'F2', 'F3', 'F4']);
    should(await ids.ids('A8', 50)).deepEqual(['F5']);
    should(await ids.ids('A9', 50)).deepEqual([]);
  });

  it('should keep a closed task and leave out an archived one', async () => {
    const rig = await open();
    await put(rig, 'F1', { ferret: 'lead', id: 'A7' });
    await put(rig, 'F2', undefined, 'F1');
    await put(rig, 'F3', undefined, 'F1');
    await sql(rig, "UPDATE tasks SET category = 'closed' WHERE id = 'F2'");
    await sql(rig, "UPDATE tasks SET archived_at = 1 WHERE id = 'F3'");
    should(await boardTopicTaskIds(rig.db).ids('A7', 50)).deepEqual(['F1', 'F2']);
  });

  it('should list at most the limit it was given', async () => {
    const rig = await open();
    await put(rig, 'F1', { ferret: 'lead', id: 'A7' });
    await put(rig, 'F2', undefined, 'F1');
    await put(rig, 'F3', undefined, 'F1');
    should(await boardTopicTaskIds(rig.db).ids('A7', 2)).deepEqual(['F1', 'F2']);
  });

  it('should throw when the store cannot be read, so the route answers 503 rather than an empty topic', async () => {
    const failing = { read: async () => ({ ok: false as const, error: { kind: 'unavailable' } }) } as never;
    let thrown: unknown;
    try {
      await boardTopicTaskIds(failing).ids('A7', 5);
    } catch (error) {
      thrown = error;
    }
    should(String(thrown)).containEql('could not list the tasks on A7');
  });
});
