/** Joins in the board's own file: the rows they are kept in, and the one write of several tasks. */
import { afterEach, describe, expect, test } from 'bun:test';
import type { Task, TaskId } from '../../../contract/index.ts';
import { SqliteMergeRecords } from '../../../daemon/adapters/store/merge-records.ts';
import { self } from '../../../daemon/adapters/store/write-parts.ts';
import { BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { withEvent } from '../../../daemon/lib/board/task-actions.ts';
import type { MergeRecord } from '../../../daemon/lib/board/merge/record.ts';
import { NOW } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { joinWorld, refusal, task } from '../../support/merge.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const world = async (tasks: readonly Task[]) => {
  const rig = await boardDbRig();
  rigs.push(rig);
  for (const each of tasks) await rig.store.write(each.id, async () => ({ task: each, result: null }));
  const records = new SqliteMergeRecords(rig.db);
  const w = joinWorld([], { store: rig.store as never, records });
  const rows = async (sql: string) => {
    const found = await rig.db.read<Record<string, unknown>>(sql);
    if (!found.ok) throw new Error(JSON.stringify(found.error));
    return found.value;
  };
  return { ...w, rig, records, rows };
};
const gone = (id: string, at = NOW): Task => {
  const base = task(id);
  return {
    ...base,
    work: { ...base.work, stage: 'dropped' },
    laneId: 'done',
    dropped: { reason: 'joined into &F2: one', at },
    history: [
      ...base.history,
      { seq: 2, at, actor: { kind: 'ferret', name: 'lead', ferret: 'lead' }, type: 'dropped', reason: 'one' },
    ],
  } as Task;
};
const noted = (of: Task, text: string): Task =>
  withEvent(of, { type: 'note', text }, { now: NOW, actor: { kind: 'owner' } });

/** The detail of a board that cannot be read; awaited, so that nothing still asks a database that is being closed. */
const unreadable = async (asked: Promise<unknown>): Promise<string> => {
  const error: unknown = await asked.then(
    () => new Error('it answered'),
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(BoardUnavailableError);
  return (error as BoardUnavailableError).detail;
};

describe('the rows of a join', () => {
  test('one row under a key of its own: it stands, is taken back, and gives its place to the next join', async () => {
    const w = await world([task('F8'), task('F2'), task('F5')]);
    await w.join('F8', 'F2');
    const kept = async () =>
      await w.rows("SELECT card_id, kind, ref, state FROM card_links WHERE card_id LIKE 'joined:%'");
    expect(await kept()).toEqual([{ card_id: 'joined:F8', kind: 'joined-into', ref: 'F2', state: 'stands' }]);
    expect((await w.records.into('F2')).map(each => each.old)).toEqual(['F8']);
    expect(await w.records.ways()).toEqual([{ old: 'F8', into: 'F2' }]);

    // Any later write of the old task leaves it alone.
    await w.rig.store.write('F8' as TaskId, async current => ({
      task: noted(current as Task, 'a word'),
      result: null,
    }));
    expect((await w.records.of('F8'))?.stands).toBe(true);

    await w.undo('F8');
    expect((await kept())[0]?.state).toBe('undone');
    expect((await w.records.of('F8'))?.record.undoneAt).toBe(NOW);
    expect([await w.records.ways(), await w.records.into('F2'), await w.records.of('F5')]).toEqual([[], [], undefined]);
    await w.join('F8', 'F5');
    expect(await kept()).toEqual([{ card_id: 'joined:F8', kind: 'joined-into', ref: 'F5', state: 'stands' }]);
  });

  test('a task that stands again by another way ends the join; one that was dropped anew does too', async () => {
    const w = await world([task('F8'), task('F2')]);
    await w.join('F8', 'F2');
    const { dropped: _gone, ...rest } = (await w.rig.store.get('F8' as TaskId)) as Task;
    const set = async (dropped: Task['dropped']) =>
      await w.rig.store.write('F8' as TaskId, async () => ({
        task: { ...rest, work: { ...rest.work, stage: dropped === null ? 'triage' : 'dropped' }, dropped } as Task,
        result: null,
      }));
    await set(null);
    expect([(await w.records.of('F8'))?.stands, await w.merges.endOf('F8')]).toEqual([false, undefined]);
    await set({ reason: 'no', at: '2026-11-01T10:00:00.000Z' });
    expect((await w.records.of('F8'))?.stands).toBe(false);
    expect((await w.records.recent('2026-10-01T00:00:00.000Z')).map(each => each.stands)).toEqual([false]);
  });

  test('more than one page of them is read whole, the branches that came along too', async () => {
    const w = await world([task('F2'), gone('F1000')]);
    const [made] = [
      {
        ...{ format: 1, old: 'F1000', into: 'F2', at: NOW, by: { kind: 'owner' }, why: 'one', until: NOW },
        ...{ droppedAt: NOW, was: null, parts: [], waits: [], prs: [], ended: [], commits: [], docs: [] },
        ...{ asks: false, on: [], anchored: [] },
      } as unknown as MergeRecord,
    ];
    const columns = (await w.rows("SELECT name FROM pragma_table_info('tasks')")).map(row => String(row.name));
    const numbers = 'WITH RECURSIVE n(i) AS (SELECT 1001 UNION ALL SELECT i + 1 FROM n WHERE i < 1449)';
    const copied = columns.map(name => (name === 'id' ? "'F' || i" : name === 'idk' ? "'F' || (100000 + i)" : name));
    const record = JSON.stringify({ ...made, branch: { name: 'feat/beds', carried: false } });
    const sent = await w.rig.db.mutate({
      request: self('test:many'),
      statements: [
        {
          sql: `INSERT INTO tasks (${columns.join(', ')}) ${numbers} SELECT ${copied.join(', ')} FROM n, tasks WHERE id = 'F1000'`,
        },
        {
          sql: `INSERT INTO card_links (card_id, kind, ref, state, state_at) ${numbers} SELECT 'joined:F' || i, 'joined-into', 'F2', 'stands', json_set(?, '$.old', 'F' || i) FROM n`,
          params: [record],
        },
      ],
      changes: [],
    });
    expect(sent.ok ? 'stored' : sent.error).toBe('stored');
    expect((await w.records.ways()).length).toBe(449);
    expect((await w.records.into('F2')).length).toBe(449);
    expect((await w.records.branches())[0]).toEqual({ old: 'F1001', into: 'F2', branch: 'feat/beds' } as never);
  });

  test('a row nobody can read is said, never guessed; a database that does not answer too', async () => {
    const w = await world([task('F8'), task('F2')]);
    await w.join('F8', 'F2');
    await w.rig.db.mutate({
      request: self('test:break'),
      statements: [
        { sql: "UPDATE card_links SET state_at = json_set(state_at, '$.until', 7) WHERE card_id = 'joined:F8'" },
      ],
      changes: [],
    });
    expect(await unreadable(w.records.of('F8' as TaskId))).not.toBe('');
    const silent = new SqliteMergeRecords({
      read: async () => ({ ok: false, error: { kind: 'failed', message: 'busy' } }) as never,
    });
    expect(await unreadable(silent.ways())).toContain('failed');
  });
});

describe('the one write of several tasks', () => {
  const both = ['F8', 'F2'] as TaskId[];
  test('stores all of them, with their stories, or none', async () => {
    const w = await world([task('F8'), task('F2')]);
    const { store } = w.rig;
    const write = async (change: (held: ReadonlyMap<TaskId, Task>) => Task[], stamp?: never) =>
      await store.writeTogether(both, async held => ({ tasks: change(held), result: 'done', answer: null }), stamp);
    const all = (held: ReadonlyMap<TaskId, Task>) => both.map(id => noted(held.get(id) as Task, 'both'));
    expect(await write(all)).toBe('done');
    expect((await store.many(both)).map(each => each.history.length)).toEqual([2, 2]);

    // One of them is not as it may be: the other is not stored either.
    const broken = write(held => [
      noted(held.get('F8' as TaskId) as Task, 'alone'),
      {
        ...(held.get('F2' as TaskId) as Task),
        history: task('F2', { title: 'x' }).history.map(each => ({ ...each, at: '2026-01-01T00:00:00.000Z' })),
      },
    ]);
    expect(await unreadable(broken)).toContain('rewrote history');
    expect(await refusal(write(() => [task('F77')]))).toContain('version-conflict');
    expect(await unreadable(write(() => []))).toContain('named none');
    expect((await store.many(both)).map(each => each.history.length)).toEqual([2, 2]);
  });

  test('a write of one of them in the same moment waits, and is judged on what stands', async () => {
    const w = await world([task('F8'), task('F2')]);
    const { store } = w.rig;
    const seen: string[] = [];
    const [, late] = await Promise.all([
      store.writeTogether(both, async held => {
        await Bun.sleep(20);
        seen.push('both');
        return {
          tasks: both.map(id => noted(held.get(id) as Task, 'both')),
          result: null,
          answer: null,
        };
      }),
      store.write('F2' as TaskId, async current => {
        seen.push(`one, on ${String((current as Task).history.length)}`);
        return { task: noted(current as Task, 'one'), result: 'one' };
      }),
    ]);
    expect([seen, late]).toEqual([['both', 'one, on 2'], 'one']);
  });

  test('forty parts and a hundred that wait go in one write, and come back in one', async () => {
    const parts = Array.from({ length: 40 }, (_, at) =>
      task(`F${String(100 + at)}`, { parent: { id: 'F8' as TaskId } }),
    );
    const waiting = Array.from({ length: 100 }, (_, at) =>
      task(`F${String(200 + at)}`, { dependsOn: [{ task: { id: 'F8' as TaskId }, until: 'done-after' }] }),
    );
    const w = await world([task('F8'), task('F2'), ...parts, ...waiting]);
    const writes = () => w.rig.calls.filter(sql => /^(?:INSERT|UPDATE|DELETE|WITH)/u.test(sql)).length;
    const [before, began] = [writes(), performance.now()];
    await w.join('F8', 'F2');
    const joined = performance.now();
    expect(writes() - before).toBe(1);
    await w.undo('F8');
    const back = performance.now();
    expect(writes() - before).toBe(2);
    expect((await w.rig.store.childrenOf(['F8' as TaskId])).length).toBe(40);
    // Printed for the reader of the run; the bound only says that it is no matter of many seconds.
    process.stdout.write(
      `joined in ${String(Math.round(joined - began))} ms, back in ${String(Math.round(back - joined))} ms\n`,
    );
    expect(back - began).toBeLessThan(10_000);
  });
});
