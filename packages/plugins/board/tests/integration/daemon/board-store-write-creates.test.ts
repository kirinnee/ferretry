/**
 * A write that CREATES tasks (`write(..., { creates })`): the parent's row, the new tasks' rows, the counters and the request
 * row are ONE mutation. A refusal anywhere (the tree is too deep, the write names the wrong tasks) leaves nothing behind, and
 * a replay of the stamped request answers what the first write stored and decides nothing.
 */
import { afterEach, expect, test } from 'bun:test';
import type { Task, TaskId } from '../../../contract/index.ts';
import type { WriteStamp } from '../../../daemon/lib/board/index.ts';
import { boardTask, MACHINE } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const rig = async (): Promise<BoardDbRig> => {
  const made = await boardDbRig();
  rigs.push(made);
  return made;
};

const child = (id: string, parent: string): Task =>
  boardTask({ id, parent: { machineId: MACHINE, id: parent as TaskId } as never });

/** What a refused promise rejected with (a test reads the refusal's fields, never matches its text). */
const refusalOf = async (work: Promise<unknown>): Promise<{ code?: string; detail?: string; message: string }> => {
  try {
    await work;
  } catch (error) {
    return error as { code?: string; detail?: string; message: string };
  }
  throw new Error('expected a refusal');
};

const stamp = (requestId: string): WriteStamp => ({ caller: 'owner:app', requestId, digest: `digest-${requestId}` });

/** A feature made through the store, so the counter has moved past its id: the first is F1, the next F2. */
const seed = async (rigged: BoardDbRig, parent: string | null = null): Promise<TaskId> => {
  const made = await rigged.store.create('feature', async id => {
    const task = parent === null ? boardTask({ id }) : child(id, parent);
    return { task, result: null };
  });
  return made.id;
};

test('a write that creates two tasks stores them with the parent, in order, and moves the counter by two', async () => {
  const rigged = await rig();
  await seed(rigged);

  const result = await rigged.store.write(
    'F1' as TaskId,
    async (current, reserved) => ({
      task: { ...(current as Task), title: 'Parent changed' },
      created: reserved.map(id => child(id, 'F1')),
      result: reserved,
    }),
    undefined,
    { creates: ['feature', 'feature'] },
  );

  expect(result).toEqual(['F2', 'F3']);
  expect((await rigged.store.get('F1' as TaskId))?.title).toBe('Parent changed');
  expect((await rigged.store.childrenOf(['F1' as TaskId])).map(task => task.id).sort()).toEqual(['F2', 'F3']);
  expect(await rigged.store.allocateId('feature')).toBe('F4');
});

test('a stamped write answers its stored answer on a replay and creates nothing more', async () => {
  const rigged = await rig();
  await seed(rigged);
  let replays = 0;
  const run = async () =>
    await rigged.store.write(
      'F1' as TaskId,
      async (current, reserved) => ({
        task: current as Task,
        created: reserved.map(id => child(id, 'F1')),
        result: reserved,
        answer: { made: reserved },
      }),
      { ...stamp('k1'), onReplay: () => (replays += 1) },
      { creates: ['feature'] },
    );

  await run();
  await run();

  expect(replays).toBe(1);
  expect((await rigged.store.replayed(stamp('k1')))?.answer).toEqual({ made: ['F2'] });
  expect(await rigged.store.replayed(stamp('never'))).toBeUndefined();
  expect((await rigged.store.childrenOf(['F1' as TaskId])).length).toBe(1);
  expect((await refusalOf(rigged.store.replayed({ ...stamp('k1'), digest: 'another' }))).code).toBe('invalid');
});

test('a task tree too deep for the new task refuses the whole write: no row, no id, no request', async () => {
  const rigged = await rig();
  await seed(rigged);
  for (let n = 2; n <= 65; n += 1) await seed(rigged, `F${n - 1}`);

  const attempt = rigged.store.write(
    'F65' as TaskId,
    async (current, reserved) => ({
      task: current as Task,
      created: reserved.map(id => child(id, 'F65')),
      result: null,
      answer: { made: reserved },
    }),
    stamp('deep'),
    { creates: ['feature'] },
  );

  const refused = await refusalOf(attempt);
  expect(refused.code).toBe('invalid');
  expect(refused.message).toContain('levels deep');
  expect(await rigged.store.get('F66' as TaskId)).toBeUndefined();
  expect(await rigged.store.allocateId('feature')).toBe('F66');
  expect(await rigged.store.replayed(stamp('deep'))).toBeUndefined();
});

test('a write that names other tasks than it reserved, or stores nothing but creates, is refused whole', async () => {
  const rigged = await rig();
  await seed(rigged);

  const wrong = async () =>
    await rigged.store.write(
      'F1' as TaskId,
      async current => ({ task: current as Task, created: [child('F9', 'F1')], result: null }),
      undefined,
      { creates: ['feature'] },
    );
  const nothing = async () =>
    await rigged.store.write(
      'F1' as TaskId,
      async (_current, reserved) => ({ task: null, created: reserved.map(id => child(id, 'F1')), result: null }),
      undefined,
      { creates: ['feature'] },
    );
  const quiet = await rigged.store.write('F1' as TaskId, async () => ({ task: null, result: 'unchanged' }), undefined, {
    creates: [],
  });

  expect((await refusalOf(wrong())).detail).toContain('did not create exactly');
  expect((await refusalOf(nothing())).detail).toContain('stored nothing');
  expect(quiet).toBe('unchanged');
  expect((await rigged.store.childrenOf(['F1' as TaskId])).length).toBe(0);
});
