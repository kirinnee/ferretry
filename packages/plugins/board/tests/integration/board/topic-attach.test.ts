/**
 * A card put on a topic wakes it (the Work model: a task attached to a topic keeps it, or brings it back), read on the real store:
 * a top task given a topic, a child made under a topic's tree, and a card moved into one call `attached` ONCE with the topic's ask id,
 * and only while the card is open. A write that changes none of that, or a card that is closed, calls nothing; a wake that fails
 * never fails the write; a watch that starts wakes the topic of its card, whatever lane the card is in.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';

type Topic = { ferret: string; id: string };

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

/** A rig whose store reports every wake it makes, and fails them when `failing` is set. */
const open = async (): Promise<{ rig: BoardDbRig; woken: string[]; fail: { on: boolean } }> => {
  const woken: string[] = [];
  const fail = { on: false };
  const rig = await boardDbRig(undefined, {
    attached: async topic => {
      woken.push(topic);
      if (fail.on) throw new Error('asks is away');
    },
  });
  rigs.push(rig);
  return { rig, woken, fail };
};

const card = (id: string, options: { topic?: Topic; parent?: string; stage?: 'work' | 'done' } = {}): Task =>
  ({
    ...workTask({ stage: options.stage ?? 'work', ...(options.topic === undefined ? {} : { topic: options.topic }) }),
    id: id as TaskId,
    ...(options.parent === undefined ? {} : { parent: { id: options.parent } }),
  }) as never;

const put = async (rig: BoardDbRig, task: Task): Promise<void> => {
  await rig.store.write(task.id, async () => ({ task: task as never, result: null }));
};
/** Rewrites a stored card: `change` gets the stored one and says what it is now. */
const rewrite = async (rig: BoardDbRig, id: string, change: (stored: Task) => Task): Promise<void> => {
  await rig.store.write(id as TaskId, async stored => ({ task: change(stored as Task) as never, result: null }));
};

const A7: Topic = { ferret: 'lead', id: 'A7' };

describe('a card put on a topic', () => {
  it('should wake the topic once when a top task is made on it, by the ask id alone', async () => {
    const { rig, woken } = await open();
    await put(rig, card('F1', { topic: { ferret: 'some/other-ferret', id: 'A7' } }));
    should(woken).deepEqual(['A7']);
  });

  it('should wake the topic when a top task is given one later, and not when it is written again', async () => {
    const { rig, woken } = await open();
    await put(rig, card('F1'));
    should(woken).deepEqual([]);
    await rewrite(rig, 'F1', stored => ({ ...stored, work: { ...stored.work!, topic: A7 } }));
    should(woken).deepEqual(['A7']);
    await rewrite(rig, 'F1', stored => ({ ...stored, title: 'new words' }));
    should(woken).deepEqual(['A7']);
  });

  it('should wake the topic of a child made under its tree, deep or not', async () => {
    const { rig, woken } = await open();
    await put(rig, card('F1', { topic: A7 }));
    woken.length = 0;
    await put(rig, card('F2', { parent: 'F1' }));
    await put(rig, card('F3', { parent: 'F2' }));
    should(woken).deepEqual(['A7', 'A7']);
  });

  it('should wake the topic of a card moved into its tree, once, and not for the same parent again', async () => {
    const { rig, woken } = await open();
    await put(rig, card('F1', { topic: A7 }));
    await put(rig, card('F9'));
    woken.length = 0;
    await rewrite(rig, 'F9', stored => ({ ...stored, parent: { id: 'F1' } }));
    should(woken).deepEqual(['A7']);
    await rewrite(rig, 'F9', stored => ({ ...stored, title: 'again' }));
    should(woken).deepEqual(['A7']);
  });

  it('should wake nothing for a card that is on no topic, or whose top task names none', async () => {
    const { rig, woken } = await open();
    await put(rig, card('F1'));
    await put(rig, card('F2', { parent: 'F1' }));
    await put(rig, card('F3', { parent: 'F404' }));
    should(woken).deepEqual([]);
  });

  it('should wake nothing for a card that is closed, new or moved', async () => {
    const { rig, woken } = await open();
    await put(rig, card('F1', { topic: A7, stage: 'done' }));
    await put(rig, card('F2', { stage: 'done', parent: 'F1' }));
    await put(rig, card('F3', { stage: 'done' }));
    await rewrite(rig, 'F3', stored => ({ ...stored, parent: { id: 'F1' } }));
    should(woken).deepEqual([]);
  });

  it('should wake the topic once an open card is put on it after it was closed', async () => {
    const { rig, woken } = await open();
    await put(rig, card('F1', { topic: A7 }));
    await put(rig, card('F2', { stage: 'done', parent: 'F1' }));
    woken.length = 0;
    await rewrite(rig, 'F2', stored => ({ ...stored, parent: null }));
    should(woken).deepEqual([]);
    await rewrite(rig, 'F2', stored => ({ ...stored, parent: { id: 'F1' }, work: { ...stored.work!, stage: 'work' } }));
    should(woken).deepEqual(['A7']);
  });

  it('should keep the write when the wake fails, and tell it once', async () => {
    const { rig, woken, fail } = await open();
    fail.on = true;
    await put(rig, card('F1', { topic: A7 }));
    should(woken).deepEqual(['A7']);
    should((await rig.store.get('F1' as TaskId))?.id).equal('F1');
    should(rig.warnings.length).equal(1);
    should(rig.warnings[0]).containEql('asks is away');
  });
});

describe('a watch that starts on a card', () => {
  it('should wake the topic of the card, whatever lane it is in', async () => {
    const { rig, woken } = await open();
    await put(rig, card('F1', { topic: A7 }));
    await put(rig, card('F2', { parent: 'F1', stage: 'done' }));
    woken.length = 0;
    await rig.store.wakeTopicOf('F2' as TaskId);
    should(woken).deepEqual(['A7']);
  });

  it('should wake nothing for a card that is not stored or is on no topic', async () => {
    const { rig, woken } = await open();
    await put(rig, card('F1'));
    await rig.store.wakeTopicOf('F1' as TaskId);
    await rig.store.wakeTopicOf('F404' as TaskId);
    should(woken).deepEqual([]);
  });

  it('should not throw when the card cannot be read', async () => {
    const { rig, woken } = await open();
    await put(rig, card('F1', { topic: A7 }));
    woken.length = 0;
    await sqlBreak(rig, 'F1');
    await rig.store.wakeTopicOf('F1' as TaskId);
    should(woken).deepEqual([]);
    should(rig.warnings.filter(warning => warning.includes('could not wake')).length).equal(1);
  });
});

/** The stored card no longer parses: the read refuses it loudly. */
const sqlBreak = async (rig: BoardDbRig, id: string): Promise<void> => {
  const done = await rig.db.mutate({
    request: { caller: 'test', requestId: `break-${id}`, digest: 'x', result: '{}' },
    statements: [{ sql: `UPDATE tasks SET body = '{"broken":true}' WHERE id = '${id}'`, params: [] }],
  });
  should(done.ok).equal(true);
};
