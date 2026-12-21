/**
 * The three reviewer probes of r3 (#2), after a REAL archive: the topic's activity is the Board's own count on the real store
 * (`topic.activity:board`, with the watches Loops says are active), and the archive and the wake are what Asks does with it (archive
 * only when nothing runs; a touch brings an archived topic back only while something does). Work that ARRIVES on an archived topic
 * (a reopened card, a closed root with an open child moved onto it, a closed card holding an active watch moved into its tree)
 * must open it again, with no transition named for it: every write touches the topic it left and the one it joined.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import { boardTopicActivity } from '../../../daemon/adapters/topic-activity.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const A7 = { ferret: 'lead', id: 'A7' };

/** A Board over a real database, and the Asks half of the topic's life: archived or not, decided by the Board's own count. */
const world = async () => {
  const watches: string[] = [];
  const archived = new Set<string>();
  let activity: ReturnType<typeof boardTopicActivity> | undefined;
  const running = async (topic: string): Promise<number> =>
    await (activity as NonNullable<typeof activity>).runningOn(topic, watches);
  const rig = await boardDbRig(undefined, {
    // Asks' `touch`: an archived topic with something running on it is open again.
    attached: async topic => {
      if (archived.has(topic) && (await running(topic)) > 0) archived.delete(topic);
    },
  });
  rigs.push(rig);
  activity = boardTopicActivity(rig.db);
  return {
    rig,
    watches,
    archived,
    /** The retention job: a topic nothing runs on is archived. */
    archive: async (topic: string): Promise<void> => {
      if ((await running(topic)) === 0) archived.add(topic);
    },
  };
};

const card = (id: string, options: { topic?: typeof A7; parent?: string; stage?: 'work' | 'done' } = {}): Task =>
  ({
    ...workTask({ stage: options.stage ?? 'work', ...(options.topic === undefined ? {} : { topic: options.topic }) }),
    id: id as TaskId,
    ...(options.parent === undefined ? {} : { parent: { id: options.parent } }),
  }) as never;
const put = async (rig: BoardDbRig, task: Task): Promise<void> => {
  await rig.store.write(task.id, async () => ({ task: task as never, result: null }));
};
const rewrite = async (rig: BoardDbRig, id: string, change: (stored: Task) => Task): Promise<void> => {
  await rig.store.write(id as TaskId, async stored => ({ task: change(stored as Task) as never, result: null }));
};

describe('work that arrives on an archived topic opens it again', () => {
  it('probe 1: a closed task is reopened on its existing topic', async () => {
    const { rig, archive, archived } = await world();
    await put(rig, card('F1', { topic: A7, stage: 'done' }));
    await archive('A7');
    should(archived.has('A7')).equal(true);
    await rewrite(rig, 'F1', stored => ({
      ...stored,
      work: { ...(stored.work as NonNullable<Task['work']>), stage: 'work' },
    }));
    should(archived.has('A7')).equal(false);
  });

  it('probe 1b: a closed child under a topic’s tree is reopened', async () => {
    const { rig, archive, archived } = await world();
    await put(rig, card('F1', { topic: A7, stage: 'done' }));
    await put(rig, card('F2', { parent: 'F1', stage: 'done' }));
    await archive('A7');
    await rewrite(rig, 'F2', stored => ({
      ...stored,
      work: { ...(stored.work as NonNullable<Task['work']>), stage: 'work' },
    }));
    should(archived.has('A7')).equal(false);
  });

  it('probe 2: a closed root with an open child is moved onto the topic', async () => {
    const { rig, archive, archived } = await world();
    await put(rig, card('F1', { stage: 'done' }));
    await put(rig, card('F2', { parent: 'F1' }));
    await put(rig, card('F9', { topic: A7, stage: 'done' }));
    await archive('A7');
    should(archived.has('A7')).equal(true);
    await rewrite(rig, 'F1', stored => ({
      ...stored,
      work: { ...(stored.work as NonNullable<Task['work']>), topic: A7 },
    }));
    should(archived.has('A7')).equal(false);
  });

  it('probe 3: a closed task that holds an active watch is moved into the topic’s tree', async () => {
    const { rig, archive, archived, watches } = await world();
    await put(rig, card('F1', { topic: A7, stage: 'done' }));
    await put(rig, card('F3', { stage: 'done' }));
    watches.push('F3');
    await archive('A7');
    should(archived.has('A7')).equal(true);
    await rewrite(rig, 'F3', stored => ({ ...stored, parent: { id: 'F1' } }));
    should(archived.has('A7')).equal(false);
  });

  it('a task that closes (or any write with nothing running) leaves an archived topic archived', async () => {
    const { rig, archive, archived } = await world();
    await put(rig, card('F1', { topic: A7, stage: 'done' }));
    await archive('A7');
    await rewrite(rig, 'F1', stored => ({
      ...stored,
      work: { ...(stored.work as NonNullable<Task['work']>), stage: 'done' },
    }));
    await put(rig, card('F2', { parent: 'F1', stage: 'done' }));
    should(archived.has('A7')).equal(true);
  });
});
