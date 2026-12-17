/**
 * Work wiring E22, the board's full-text index on an in-memory file: the appended schema keeps `tasks_fts` current through
 * every write (insert, update, note, archive, delete), the search finds by words with its filters, answers `more` instead of
 * an error when its read is late, and every statement names the index.
 */
import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { err, ok } from '@ferretry/std';
import { BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import type { Task } from '../../../contract/index.ts';
import { BOARD_DB_SCHEMA } from '../../../daemon/adapters/store/board-db-schema.ts';
import { INSERT_TASK_SQL } from '../../../daemon/adapters/store/board-db-sql.ts';
import { cardParams, cardRow } from '../../../daemon/adapters/store/card-rows.ts';
import {
  MAX_TASK_CANDIDATES,
  TASK_COUNT_CAP,
  TaskSearch,
  type TaskSearchRequest,
  taskSearchSql,
} from '../../../daemon/adapters/store/task-search.ts';
import { boardTask } from '../../support/board.ts';
import { TOPIC, workTask } from '../../support/work.ts';

const open = (): Database => {
  const db = new Database(':memory:');
  for (const statement of BOARD_DB_SCHEMA) db.run(statement);
  return db;
};
const put = (db: Database, task: Task, category: 'active' | 'closed' | undefined = 'active'): void => {
  db.run(INSERT_TASK_SQL, cardParams(cardRow(task, category, () => true)) as never);
};
const searching = (db: Database, budgetMs?: number): TaskSearch =>
  new TaskSearch(
    {
      page: async (sql, params) => ok(db.query(sql).all(...((params ?? []) as never[])) as never),
    },
    budgetMs,
  );
const find = async (db: Database, q: string, more: Partial<TaskSearchRequest> = {}) =>
  await searching(db).find({ q, open: false, limit: 20, ...more });
const ftsIds = (db: Database): string[] =>
  (db.query('SELECT task_id AS id FROM tasks_fts ORDER BY task_id').all() as { id: string }[]).map(row => row.id);

describe('the index follows every write', () => {
  it('should index a new task and find it by title, ask, brief and id', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Speed up file sync', brief: 'the zebra cache' }));
    put(db, boardTask({ id: 'B2', title: 'Other thing' }));
    expect((await find(db, 'sync')).ids).toEqual(['F1']);
    expect((await find(db, 'zebr')).ids).toEqual(['F1']);
    expect((await find(db, 'build board')).ids.toSorted()).toEqual(['B2', 'F1']);
    expect((await find(db, '&B2')).ids).toEqual(['B2']);
    expect((await find(db, 'nothing here')).ids).toEqual([]);
  });

  it('should re-index an update, and drop what the update took away', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'alpha' }));
    db.run("UPDATE tasks SET title = 'bravo' WHERE id = 'F1'");
    expect((await find(db, 'alpha')).ids).toEqual([]);
    expect((await find(db, 'bravo')).ids).toEqual(['F1']);
  });

  it('should find the words of an appended note, and only the newest twenty notes', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'plain' }));
    const note = (seq: number, text: string): void => {
      db.run(
        "INSERT INTO card_events (card_id, seq, at, who, kind, bulk, text, data) VALUES ('F1', ?, '2026-12-01T00:00:00.000Z', 'lead', 'note', 1, ?, '{}')",
        [seq, text],
      );
    };
    note(1, 'the oldest quokka');
    expect((await find(db, 'quokka')).ids).toEqual(['F1']);
    for (let seq = 2; seq <= 22; seq += 1) note(seq, `filler ${seq}`);
    expect((await find(db, 'quokka')).ids).toEqual([]);
    expect((await find(db, 'filler')).ids).toEqual(['F1']);
  });

  it('should not index another kind of event', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'plain' }));
    db.run(
      "INSERT INTO card_events (card_id, seq, at, who, kind, bulk, text, data) VALUES ('F1', 1, '2026-12-01T00:00:00.000Z', 'lead', 'moved', 0, 'wombat', '{}')",
    );
    expect((await find(db, 'wombat')).ids).toEqual([]);
  });

  it('should leave an archived task out, bring it back when unarchived, and forget a deleted one', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'keeper' }));
    db.run("UPDATE tasks SET archived_at = '2026-12-01T00:00:00.000Z' WHERE id = 'F1'");
    expect(ftsIds(db)).toEqual([]);
    db.run("UPDATE tasks SET archived_at = NULL WHERE id = 'F1'");
    expect(ftsIds(db)).toEqual(['F1']);
    db.run("DELETE FROM tasks WHERE id = 'F1'");
    expect(ftsIds(db)).toEqual([]);
  });

  it('should fill a file that already holds tasks when the appended tail runs', async () => {
    const db = new Database(':memory:');
    const tail = BOARD_DB_SCHEMA.findIndex(statement => statement.includes('CREATE VIRTUAL TABLE tasks_fts'));
    for (const statement of BOARD_DB_SCHEMA.slice(0, tail)) db.run(statement);
    put(db, boardTask({ id: 'F1', title: 'old task' }));
    for (const statement of BOARD_DB_SCHEMA.slice(tail)) db.run(statement);
    expect((await find(db, 'old')).ids).toEqual(['F1']);
  });
});

describe('the search', () => {
  it('should answer nothing for a query with no words, without reading the database', async () => {
    let reads = 0;
    const search = new TaskSearch({
      page: async () => {
        reads += 1;
        return ok([]);
      },
    });
    expect(await search.find({ q: ' -- ', open: false, limit: 5 })).toEqual({ ids: [], total: 0, more: false });
    expect(reads).toBe(0);
  });

  it('should rank a title match above a match in the brief, and count the matches', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Other', brief: 'mentions cache once' }));
    put(db, boardTask({ id: 'F2', title: 'cache layer' }));
    expect(await find(db, 'cache')).toEqual({ ids: ['F2', 'F1'], total: 2, more: false });
  });

  it('should page by limit and say there is more', async () => {
    const db = open();
    for (const id of ['F1', 'F2', 'F3']) put(db, boardTask({ id, title: 'shared word' }));
    const hits = await find(db, 'shared', { limit: 2 });
    expect(hits.ids).toHaveLength(2);
    expect(hits.more).toBe(true);
    expect(hits.total).toBe(3);
  });

  it('should never ask for more candidates than the cap', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'shared' }));
    const seen: unknown[][] = [];
    const search = new TaskSearch({
      page: async (sql, params) => {
        seen.push([...(params ?? [])]);
        return ok(db.query(sql).all(...((params ?? []) as never[])) as never);
      },
    });
    await search.find({ q: 'shared', open: false, limit: 5000 });
    expect(seen.some(params => params.at(-1) === MAX_TASK_CANDIDATES + 1)).toBe(true);
  });

  it('should say there is more when the count passes its cap', async () => {
    const search = new TaskSearch({
      page: async sql =>
        sql.includes('count(*)') ? ok([{ n: TASK_COUNT_CAP + 1 }] as never) : ok([{ id: 'F1' }] as never),
    });
    expect(await search.find({ q: 'x', open: false, limit: 5 })).toEqual({
      ids: ['F1'],
      total: TASK_COUNT_CAP,
      more: true,
    });
  });

  it('should filter by project, by open, and by the closed window', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'shared one' }));
    put(db, boardTask({ id: 'F2', title: 'shared two' }), 'closed');
    expect((await find(db, 'shared', { open: true })).ids).toEqual(['F1']);
    expect((await find(db, 'shared', { project: 'elsewhere' })).ids).toEqual([]);
    expect((await find(db, 'shared', { closedSince: '2999-01-01T00:00:00.000Z' })).ids).toEqual(['F1']);
    expect((await find(db, 'shared', { closedSince: '2000-01-01T00:00:00.000Z' })).ids.toSorted()).toEqual([
      'F1',
      'F2',
    ]);
  });

  it('should filter by topic: the top tasks of the agenda item and every task under them', async () => {
    const db = open();
    put(db, workTask({ stage: 'spec', topic: TOPIC }, { id: 'F1', title: 'shared top' }));
    put(db, boardTask({ id: 'F2', title: 'shared child', parent: { id: 'F1', machineId: boardTask().machineId } }));
    put(db, boardTask({ id: 'F3', title: 'shared stranger' }));
    expect((await find(db, 'shared', { topic: 'A7' })).ids.toSorted()).toEqual(['F1', 'F2']);
    expect((await find(db, 'shared', { topic: 'A8' })).ids).toEqual([]);
  });

  it('should answer "more" and nothing else when the read is late or the worker busy', async () => {
    for (const kind of ['timeout', 'busy'] as const) {
      const search = new TaskSearch({ page: async () => err({ kind }) });
      expect(await search.find({ q: 'x', open: false, limit: 5 })).toEqual({ ids: [], total: 0, more: true });
    }
  });

  it('should refuse with the board’s unavailable answer a read that failed for another reason', async () => {
    const search = new TaskSearch({ page: async () => err({ kind: 'failed', message: 'disk' }) });
    await expect(search.find({ q: 'x', open: false, limit: 5 })).rejects.toBeInstanceOf(BoardUnavailableError);
  });

  it('should count what it found when the count itself cannot be read', async () => {
    const search = new TaskSearch({
      page: async sql =>
        sql.includes('count(*)') ? err({ kind: 'failed', message: 'x' }) : ok([{ id: 'F1' }] as never),
    });
    expect(await search.find({ q: 'x', open: false, limit: 5 })).toEqual({ ids: ['F1'], total: 1, more: false });
  });

  it('should carry the budget as the deadline of both statements', async () => {
    const deadlines: (number | undefined)[] = [];
    const search = new TaskSearch(
      {
        page: async (_sql, _params, options) => {
          deadlines.push(options?.deadlineMs);
          return ok([] as never);
        },
      },
      123,
    );
    await search.find({ q: 'x', open: false, limit: 5 });
    expect(deadlines).toEqual([123, 123]);
  });
});

describe('the plan', () => {
  const plans = (request: Partial<TaskSearchRequest>): string[] => {
    const db = open();
    const sql = taskSearchSql({ q: 'x', open: false, limit: 5, ...request }, '"x"*');
    const plan = (statement: string, params: readonly unknown[]): string =>
      (db.query(`EXPLAIN QUERY PLAN ${statement}`).all(...(params as never[])) as { detail: string }[])
        .map(row => row.detail)
        .join('\n');
    return [plan(sql.page, [...sql.params, 5]), plan(sql.count, sql.params)];
  };

  it('should name the full-text index and never scan the tasks table', () => {
    for (const request of [{}, { open: true }, { project: 'p' }, { closedSince: '2026-01-01T00:00:00.000Z' }]) {
      for (const plan of plans(request)) {
        expect(plan).toContain('VIRTUAL TABLE INDEX');
        expect(plan).not.toMatch(/SCAN tasks\b(?!_)/u);
      }
    }
  });

  it('should walk a topic by its indexes', () => {
    for (const plan of plans({ topic: 'A7' })) {
      expect(plan).toContain('VIRTUAL TABLE INDEX');
      expect(plan).not.toMatch(/SCAN (?:tasks|c)\b(?! USING)/u);
    }
  });
});
