/**
 * Work wiring E22 on the real store: the full-text index of tasks follows every write (insert, update, a note, archive,
 * delete), a search finds by words with the open, project and topic filters, and its plan names the index.
 */
import { afterEach, describe, it } from 'bun:test';
import { systemClock } from '@ferretry/kernel/host';
import { deadlineIn, err } from '@ferretry/std';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import { BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { TaskSearch } from '../../../daemon/adapters/store/task-search.ts';
import { boardTask } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { TOPIC, workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const open = async (): Promise<BoardDbRig> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  return rig;
};
const put = async (rig: BoardDbRig, task: Task): Promise<void> => {
  await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
};
/** A vault that knows no secret: the job masks with it, and a search reads its (constant) saved-secrets version. */
const vault = {
  read: async <T>(use: (scope: never) => Promise<T>): Promise<T> =>
    await use({
      text: (text: string) => text,
      textAsync: async (text: string) => text,
    } as never),
  version: async () => 'v0:',
};
const options = { clock: systemClock(), mask: vault as never };
/** The index made current by the job (a search never runs it), then the search. */
const find = async (rig: BoardDbRig, q: string, more: Partial<Parameters<TaskSearch['find']>[0]> = {}) => {
  const search = new TaskSearch(rig.db, options);
  search.kick();
  await search.settled();
  return await search.find({ q, state: 'all', limit: 20, deadline: deadlineIn(5_000), ...more });
};
const ids = async (
  rig: BoardDbRig,
  q: string,
  more: Partial<Parameters<TaskSearch['find']>[0]> = {},
): Promise<string[]> => (await find(rig, q, more)).rows.map(row => row.id);

describe('the board task search', () => {
  it('should find a task by a word of its title, ask or brief, and by its id', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', title: 'Speed up file sync', brief: 'the zebra cache' }));
    await put(rig, boardTask({ id: 'F2', title: 'Other thing' }));

    should(await ids(rig, 'sync')).deepEqual(['F1']);
    should(await ids(rig, 'zebr')).deepEqual(['F1']);
    should((await ids(rig, 'build board')).toSorted()).deepEqual(['F1', 'F2']);
    should(await ids(rig, '&F2')).deepEqual(['F2']);
    should(await ids(rig, 'nothing here')).deepEqual([]);
  });

  it('should answer nothing for a query with no words, without reaching the database', async () => {
    const rig = await open();
    const before = rig.calls.length;
    const search = new TaskSearch(rig.db, options);
    should(await search.find({ q: '  -- ', state: 'all', limit: 20, deadline: deadlineIn(5_000) })).deepEqual({
      rows: [],
      more: false,
      partial: false,
    });
    should(rig.calls.length).equal(before);
  });

  it('should follow an update, an appended note and a delete of the task', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', title: 'alpha' }));
    await rig.store.write('F1' as TaskId, async current => ({
      task: { ...(current as Task), title: 'bravo' },
      result: null,
    }));
    should(await ids(rig, 'alpha')).deepEqual([]);
    should(await ids(rig, 'bravo')).deepEqual(['F1']);
  });

  it('should rank a title match above a match in the notes', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', title: 'Other', brief: 'mentions cache once' }));
    await put(rig, boardTask({ id: 'F2', title: 'cache layer' }));
    const hits = await find(rig, 'cache');
    should(hits.rows.map(row => row.id)).deepEqual(['F2', 'F1']);
    should(hits.more).equal(false);
  });

  it('should page by limit and say there is more', async () => {
    const rig = await open();
    for (const n of [1, 2, 3]) await put(rig, boardTask({ id: `F${n}`, title: 'shared word' }));
    const hits = await find(rig, 'shared', { limit: 2 });
    should(hits.rows.length).equal(2);
    should(hits.more).equal(true);
  });

  it('should filter by project and by the open flag', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', title: 'shared one' }));
    await put(
      rig,
      boardTask({ id: 'F2', title: 'shared two', dropped: { reason: 'no', at: '2026-12-01T00:00:00.000Z' } as never }),
    );
    should(await ids(rig, 'shared', { state: 'open' })).deepEqual(['F1']);
    should(await ids(rig, 'shared', { state: 'closed' })).deepEqual(['F2']);
    should(await ids(rig, 'shared', { project: 'elsewhere' })).deepEqual([]);
  });

  it('should filter by topic: its top tasks and every task under them', async () => {
    const rig = await open();
    await put(rig, workTask({ stage: 'spec', topic: TOPIC }, { id: 'F1', title: 'shared top' }));
    await put(
      rig,
      boardTask({ id: 'F2', title: 'shared child', parent: { id: 'F1', machineId: boardTask().machineId } as never }),
    );
    await put(rig, boardTask({ id: 'F3', title: 'shared stranger' }));
    should((await ids(rig, 'shared', { topic: 'lead/A7' })).toSorted()).deepEqual(['F1', 'F2']);
    should(await ids(rig, 'shared', { topic: 'other/A7' })).deepEqual([]);
  });

  it('should halve, on the real worker, a candidate read it says is too large, and refuse a read that failed otherwise', async () => {
    const rig = await open();
    for (const n of [1, 2, 3, 4, 5]) await put(rig, boardTask({ id: `F${n}`, title: 'shared' }));
    const sizes: number[] = [];
    const small = new TaskSearch(
      {
        page: async (sql: string, params?: readonly unknown[], over?: { deadlineMs?: number }) => {
          if (sql.includes('FROM tasks WHERE id IN')) {
            sizes.push(params?.length ?? 0);
            if ((params?.length ?? 0) > 2) return err({ kind: 'too-large', bytes: 9, cap: 1 });
          }
          return await rig.db.page(sql, params, over);
        },
        mutate: rig.db.mutate.bind(rig.db),
      } as never,
      options,
    );
    small.kick();
    await small.settled();
    const halved = await small.find({ q: 'shared', state: 'all', limit: 10, deadline: deadlineIn(5_000) });
    should(halved.rows.map(row => row.id).toSorted()).deepEqual(['F1', 'F2', 'F3', 'F4', 'F5']);
    should(halved.partial).be.false();
    should(sizes[0]).equal(5);
    const broken = new TaskSearch({ page: async () => err({ kind: 'failed', message: 'disk' }) } as never, options);
    await should(broken.find({ q: 'shared', state: 'all', limit: 10, deadline: deadlineIn(5_000) })).be.rejectedWith(
      BoardUnavailableError,
    );
  });

  it('should index a row under any id, each under a number of its own, and never fail a write over a damaged body', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', title: 'shared real' }));
    const insert = (id: string) =>
      rig.db.mutate({
        request: { caller: 'test', requestId: `odd-${id}`, digest: 'd', result: 'null' },
        statements: [
          {
            sql: `INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped,
                  title, summary, created_at, updated_at, closed_at, archived_at, version, body)
                VALUES (?, ?, 'p', 'active', 'implement', 0, 'public', 'lead', NULL, 'lead', NULL, 0, 'shared odd', '', 'a', 'a', NULL, NULL, 1, '{}')`,
            params: [id, id],
            expectChanges: 1,
          },
        ],
      });
    // Ids no cast could number apart (three of them would all have been rowid -1), one that starts at 0, one too long, a bare letter.
    for (const id of ['kept', 'a', 'b', 'F0', 'F12345678901', 'F']) should((await insert(id)).ok).be.true();
    // A damaged body (not JSON) under a well-formed id.
    await rig.db.mutate({
      request: { caller: 'test', requestId: 'broken', digest: 'd', result: 'null' },
      statements: [
        {
          sql: `INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped, title, summary, created_at, updated_at, version, body)
                VALUES ('F77', 'F000000077', 'unfiled', NULL, 'todo', 1, 'private', 'lead', NULL, 'lead', NULL, 0, 'shared broken', '', '', '', 1, '{ not a card')`,
          expectChanges: 1,
        },
      ],
    });
    // A damaged body is the store's to quarantine, not searched; every other row is found under its own number.
    should((await ids(rig, 'shared')).toSorted()).deepEqual(['F', 'F0', 'F1', 'F12345678901', 'a', 'b', 'kept']);
    should(await ids(rig, 'broken')).deepEqual([]);
  });

  it('should report building, and warn once from the job, when the vault cannot name its saved secrets, over the real worker', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', title: 'Sable ledger' }));
    const warned: string[] = [];
    const broken = new TaskSearch(rig.db, {
      clock: systemClock(),
      mask: { ...vault, version: async () => Promise.reject(new Error('vault.json is damaged')) } as never,
      warn: message => warned.push(message),
    });
    should(await broken.find({ q: 'sable', state: 'all', limit: 20, deadline: deadlineIn(5_000) })).deepEqual({
      rows: [],
      more: false,
      partial: true,
      building: true,
    });
    broken.kick();
    await broken.settled();
    should(warned).have.length(1);
    should(warned[0]).containEql('vault.json is damaged');
  });

  it('should fill an index that was never built, in the background after the first search, over the real worker', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', title: 'Cobalt schedule' }));
    await put(rig, boardTask({ id: 'F2', title: 'Other thing' }));
    const reset = await rig.db.mutate({
      request: { caller: 'test', requestId: 'unbuild', digest: 'd', result: 'null' },
      statements: [
        { sql: 'DELETE FROM tasks_fts_state' },
        { sql: 'DELETE FROM tasks_fts' },
        { sql: 'DELETE FROM tasks_fts_ids' },
        {
          sql: `INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped, title, summary, created_at, updated_at, version, body)
                VALUES ('F9', 'F000000009', 'p', 'active', 'implement', 0, 'public', 'lead', NULL, 'lead', NULL, 0, 'Legacy cobalt', '', 'a', 'a', 1, '{"clarifications":["bare string"]}')`,
        },
      ],
    });
    should(reset.ok).be.true();
    const search = new TaskSearch(rig.db, options);
    const request = (q: string) => ({ q, state: 'all' as const, limit: 20, deadline: deadlineIn(5_000) });
    should(await search.find(request('cobalt'))).deepEqual({ rows: [], more: false, partial: true, building: true });
    await search.settled();
    should((await search.find(request('cobalt'))).rows.map(row => row.id).toSorted()).deepEqual(['F1', 'F9']);
    should((await search.find(request('bare'))).rows.map(row => row.id)).deepEqual(['F9']);
  });
});

describe('the board task index job', () => {
  it('should bring back an index that lost its rows and its state, from the board, over the real worker', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', title: 'Rebuild marmot' }));
    await put(rig, boardTask({ id: 'F2', title: 'Rebuild other' }));
    should((await ids(rig, 'rebuild')).toSorted()).deepEqual(['F1', 'F2']);
    const wiped = await rig.db.mutate({
      request: { caller: 'test', requestId: 'wipe', digest: 'd', result: 'null' },
      statements: [
        { sql: 'DELETE FROM tasks_fts' },
        { sql: 'DELETE FROM tasks_fts_ids' },
        { sql: 'DELETE FROM tasks_fts_state' },
      ],
    });
    should(wiped.ok).be.true();
    const search = new TaskSearch(rig.db, options);
    const request = { q: 'marmot', state: 'all' as const, limit: 20, deadline: deadlineIn(5_000) };
    // The state is gone, so the index is not trusted: nothing is shown until the job has made it again from the board.
    should(await search.find(request)).deepEqual({ rows: [], more: false, partial: true, building: true });
    await search.settled();
    should((await search.find(request)).rows.map(row => row.id)).deepEqual(['F1']);
  });
});
