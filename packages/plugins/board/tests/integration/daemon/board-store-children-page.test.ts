/**
 * `childrenOf` pages a parent's children and halves its page when the worker answers "too large". It must end on the
 * size of the page it ACTUALLY read, not on the first size it asked for: a halved page of 12 is shorter than 25 yet
 * is not the last one.
 */
import { afterEach, expect, test } from 'bun:test';
import type { DbFailure } from '@ferretry/kernel/worker-db';
import type { Task, TaskId } from '../../../contract/index.ts';
import { type BoardDb } from '../../../daemon/adapters/store/lazy-db.ts';
import { SqliteTaskStore } from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/index.ts';
import { boardTask, MACHINE } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const TOO_LARGE: DbFailure = { kind: 'too-large', bytes: 2_000_000, cap: 1_000_000 };
const limitOf = (sql: string): number => Number(/LIMIT (\d+)$/.exec(sql)?.[1] ?? 0);
const child = (id: string, parent: string): Task =>
  boardTask({ id, parent: { machineId: MACHINE, id: parent as TaskId } as never });

test('a parent with more children than a halved page returns every child', async () => {
  const rig = await boardDbRig();
  rigs.push(rig);
  const write = async (task: Task): Promise<void> => {
    await rig.store.write(task.id, async () => ({ task, result: null }));
  };
  await write(boardTask({ id: 'F1' }));
  const expected: string[] = [];
  for (let n = 2; n <= 31; n += 1) {
    await write(child(`F${n}`, 'F1'));
    expected.push(`F${n}`);
  }
  const db: BoardDb = {
    ...rig.db,
    read: async (sql, params, options) =>
      sql.includes('WHERE parent IN') && limitOf(sql) > 12
        ? { ok: false, error: TOO_LARGE }
        : await rig.db.read(sql, params, options),
  };
  const store = new SqliteTaskStore({
    db,
    serial: new KeyedSerial(),
    diagnostics: { warn: () => undefined },
    machineId: () => MACHINE,
    now: () => new Date().toISOString(),
    categoryOf: async task => (task.laneId === 'closed' ? 'closed' : task.laneId === 'todo' ? 'backlog' : 'active'),
  });

  const found = (await store.childrenOf(['F1' as TaskId])).map(card => card.id);

  expect(found.sort()).toEqual([...expected].sort());
});
