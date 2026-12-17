/**
 * Work wiring E22, the board's full-text index on an in-memory file: the appended schema keeps `tasks_fts` current through
 * every write (insert, update, note, archive, delete), the search finds by words with its filters, keeps ONE window and ONE
 * order for every page, answers `partial` instead of an error when a read is late, and every statement names the index.
 */
import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { deadlineIn, err, ok } from '@ferretry/std';
import { BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import type { Task } from '../../../contract/index.ts';
import { BOARD_DB_SCHEMA } from '../../../daemon/adapters/store/board-db-schema.ts';
import { INSERT_TASK_SQL } from '../../../daemon/adapters/store/board-db-sql.ts';
import { cardParams, cardRow } from '../../../daemon/adapters/store/card-rows.ts';
import { rowidOf, rowidSql } from '../../../daemon/adapters/store/task-search-schema.ts';
import {
  MAX_TASK_CANDIDATES,
  TaskSearch,
  type TaskSearchRequest,
  taskSearchPlans,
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
const portOf = (db: Database) => ({
  page: async (sql: string, params?: readonly unknown[]) =>
    ok(db.query(sql).all(...((params ?? []) as never[])) as never),
});
const find = async (db: Database, q: string, more: Partial<TaskSearchRequest> = {}) =>
  await new TaskSearch(portOf(db)).find({ q, state: 'all', limit: 20, deadline: deadlineIn(10_000), ...more });
const idsOf = async (db: Database, q: string, more: Partial<TaskSearchRequest> = {}): Promise<string[]> =>
  (await find(db, q, more)).rows.map(row => row.id);
const ftsIds = (db: Database): string[] =>
  (db.query('SELECT task_id AS id FROM tasks_fts ORDER BY task_id').all() as { id: string }[]).map(row => row.id);

describe('the index follows every write', () => {
  it('should index a new task and find it by title, ask, brief and id', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Speed up file sync', brief: 'the zebra cache' }));
    put(db, boardTask({ id: 'B2', title: 'Other thing' }));
    expect(await idsOf(db, 'sync')).toEqual(['F1']);
    expect(await idsOf(db, 'zebr')).toEqual(['F1']);
    expect((await idsOf(db, 'build board')).toSorted()).toEqual(['B2', 'F1']);
    expect(await idsOf(db, '&B2')).toEqual(['B2']);
    expect(await idsOf(db, 'nothing here')).toEqual([]);
  });

  it('should find the plural and the clarifications of a task, as the final ranking does', async () => {
    const db = open();
    put(
      db,
      boardTask({
        id: 'F1',
        title: 'Alerts staging',
        clarifications: [{ text: 'wombat investigation', at: '2026-12-01T00:00:00.000Z' }] as never,
      }),
    );
    expect(await idsOf(db, 'alert staging')).toEqual(['F1']);
    expect(await idsOf(db, 'wombat')).toEqual(['F1']);
  });

  it('should re-index an update, and drop what the update took away', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'alpha' }));
    db.run("UPDATE tasks SET title = 'bravo' WHERE id = 'F1'");
    expect(await idsOf(db, 'alpha')).toEqual([]);
    expect(await idsOf(db, 'bravo')).toEqual(['F1']);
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
    expect(await idsOf(db, 'quokka')).toEqual(['F1']);
    for (let seq = 2; seq <= 22; seq += 1) note(seq, `filler ${seq}`);
    expect(await idsOf(db, 'quokka')).toEqual([]);
    expect(await idsOf(db, 'filler')).toEqual(['F1']);
  });

  it('should not index another kind of event', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'plain' }));
    db.run(
      "INSERT INTO card_events (card_id, seq, at, who, kind, bulk, text, data) VALUES ('F1', 1, '2026-12-01T00:00:00.000Z', 'lead', 'moved', 0, 'wombat', '{}')",
    );
    expect(await idsOf(db, 'wombat')).toEqual([]);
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
    expect(await idsOf(db, 'old')).toEqual(['F1']);
  });

  it('should compute a task’s rowid in TypeScript exactly as the schema does', () => {
    const db = new Database(':memory:');
    for (const id of ['B1', 'F2', 'I33', 'C444', 'F999999999']) {
      const row = db.query(`SELECT ${rowidSql('?')} AS n`).get(id, id) as { n: number };
      expect(rowidOf(id)).toBe(row.n);
    }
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
    expect(await search.find({ q: ' -- ', state: 'all', limit: 5, deadline: deadlineIn(1_000) })).toEqual({
      rows: [],
      more: false,
      partial: false,
    });
    expect(reads).toBe(0);
  });

  it('should rank a title match above a match in the brief, and give the rows the answer needs', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Other', brief: 'mentions cache once' }));
    put(db, boardTask({ id: 'F2', title: 'cache layer' }));
    const hits = await find(db, 'cache');
    expect(hits.rows.map(row => row.id)).toEqual(['F2', 'F1']);
    expect(hits).toMatchObject({ more: false, partial: false });
    expect(hits.rows[1]).toMatchObject({ id: 'F1', title: 'Other', owner: 'lead', dropped: 0 });
    expect(hits.rows[1]?.fbody).toContain('mentions cache once');
  });

  it('should hold ONE window and ONE order: three equal cards come out the same however many are asked for', async () => {
    const db = open();
    for (const [id, at] of [
      ['F1', '2026-10-01T00:00:00.000Z'],
      ['F2', '2026-10-10T00:00:00.000Z'],
      ['F3', '2026-10-29T00:00:00.000Z'],
    ] as const) {
      put(db, boardTask({ id, title: 'Relay' }));
      db.run('UPDATE tasks SET updated_at = ? WHERE id = ?', [at, id]);
    }
    // Equal hits: the newest id first, always, whatever the window.
    const all = await idsOf(db, 'relay', { limit: 3 });
    expect(all).toEqual(['F3', 'F2', 'F1']);
    expect((await idsOf(db, 'relay', { limit: 1 }))[0]).toBe('F3');
    expect(await idsOf(db, 'relay', { limit: 2 })).toEqual(['F3', 'F2']);
    expect((await find(db, 'relay', { limit: 2 })).more).toBe(true);
    expect((await find(db, 'relay', { limit: 3 })).more).toBe(false);
  });

  it('should break a tie by the newest id, so equal hits never swap between two searches', async () => {
    const db = open();
    for (const id of ['F4', 'F3', 'F2', 'F1'])
      put(db, boardTask({ id, title: 'Same', createdAt: '2026-10-01T00:00:00.000Z' }));
    db.run("UPDATE tasks SET updated_at = '2026-10-01T00:00:00.000Z'");
    const first = await idsOf(db, 'same');
    expect(await idsOf(db, 'same')).toEqual(first);
    expect(first).toHaveLength(4);
  });

  it('should never ask for more candidates than the window it was given', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'shared' }));
    const seen: unknown[][] = [];
    const search = new TaskSearch({
      page: async (sql, params) => {
        seen.push([...(params ?? [])]);
        return ok(db.query(sql).all(...((params ?? []) as never[])) as never);
      },
    });
    await search.find({ q: 'shared', state: 'all', limit: MAX_TASK_CANDIDATES, deadline: deadlineIn(1_000) });
    expect(seen[0]?.at(-1)).toBe(MAX_TASK_CANDIDATES + 1);
  });

  it('should filter by project, by state, and by the closed window and its other side', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'shared one' }));
    put(db, boardTask({ id: 'F2', title: 'shared two' }), 'closed');
    db.run("UPDATE tasks SET updated_at = '2026-01-01T00:00:00.000Z' WHERE id = 'F2'");
    expect(await idsOf(db, 'shared', { state: 'open' })).toEqual(['F1']);
    expect(await idsOf(db, 'shared', { state: 'closed' })).toEqual(['F2']);
    expect(await idsOf(db, 'shared', { project: 'elsewhere' })).toEqual([]);
    expect(await idsOf(db, 'shared', { closedSince: '2999-01-01T00:00:00.000Z' })).toEqual(['F1']);
    expect((await idsOf(db, 'shared', { closedSince: '2000-01-01T00:00:00.000Z' })).toSorted()).toEqual(['F1', 'F2']);
    expect(await idsOf(db, 'shared', { closedSince: '2026-06-01T00:00:00.000Z', olderOnly: true })).toEqual(['F2']);
  });

  it('should find a task by its id whatever its age, outside the window', async () => {
    const db = open();
    put(db, boardTask({ id: 'F7', title: 'ancient decision' }), 'closed');
    db.run("UPDATE tasks SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = 'F7'");
    const since = '2026-01-01T00:00:00.000Z';
    expect(await idsOf(db, 'ancient', { closedSince: since })).toEqual([]);
    expect(await idsOf(db, 'F7', { closedSince: since, named: 'F7' })).toEqual(['F7']);
    expect(await idsOf(db, '&F7', { closedSince: since, named: 'F7' })).toEqual(['F7']);
    expect(await idsOf(db, 'F7', { closedSince: since, named: 'F7', state: 'open' })).toEqual([]);
  });

  it('should filter by the qualified topic key: its top tasks and every task under them, and no other ferret’s', async () => {
    const db = open();
    put(db, workTask({ stage: 'spec', topic: TOPIC }, { id: 'F1', title: 'Quartz alpha' }));
    put(db, workTask({ stage: 'spec', topic: { ferret: 'other', id: 'A7' } }, { id: 'F2', title: 'Quartz beta' }));
    put(db, boardTask({ id: 'F3', title: 'Quartz child', parent: { id: 'F1', machineId: boardTask().machineId } }));
    put(db, boardTask({ id: 'F4', title: 'Quartz stranger' }));
    expect((await idsOf(db, 'quartz', { topic: 'lead/A7' })).toSorted()).toEqual(['F1', 'F3']);
    expect(await idsOf(db, 'quartz', { topic: 'other/A7' })).toEqual(['F2']);
    expect(await idsOf(db, 'quartz', { topic: 'lead/A8' })).toEqual([]);
  });

  it('should keep what it read and say partial when the candidates are late, and answer partial when the index is', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'shared one' }));
    for (const kind of ['timeout', 'busy'] as const) {
      const first = new TaskSearch({ page: async () => err({ kind }) });
      expect(await first.find({ q: 'x', state: 'all', limit: 5, deadline: deadlineIn(1_000) })).toEqual({
        rows: [],
        more: false,
        partial: true,
      });
      let reads = 0;
      const later = new TaskSearch({
        page: async (sql, params) => {
          reads += 1;
          return reads === 1 ? ok(db.query(sql).all(...((params ?? []) as never[])) as never) : err({ kind });
        },
      });
      expect(await later.find({ q: 'shared', state: 'all', limit: 5, deadline: deadlineIn(1_000) })).toEqual({
        rows: [],
        more: false,
        partial: true,
      });
    }
  });

  it('should keep the named task when the window read is late, and the window when the named one is', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'shared one' }));
    const flaky = (lateWhen: (sql: string) => boolean) =>
      new TaskSearch({
        page: async (sql, params) =>
          lateWhen(sql) ? err({ kind: 'timeout' }) : ok(db.query(sql).all(...((params ?? []) as never[])) as never),
      });
    const request = { q: 'shared', state: 'all', limit: 5, named: 'F1', deadline: deadlineIn(1_000) } as const;
    const windowLate = await flaky(sql => sql.includes('ORDER BY')).find(request);
    expect(windowLate.rows.map(row => row.id)).toEqual(['F1']);
    expect(windowLate.partial).toBe(true);
    const namedLate = await flaky(sql => sql.includes('AND rowid = ?')).find(request);
    expect(namedLate.rows.map(row => row.id)).toEqual(['F1']);
    expect(namedLate.partial).toBe(true);
  });

  it('should answer partial at once, reading nothing, for a budget already spent', async () => {
    let reads = 0;
    const search = new TaskSearch({
      page: async () => {
        reads += 1;
        return ok([]);
      },
    });
    const answer = await search.find({ q: 'x', state: 'all', limit: 5, deadline: { remainingMs: () => 0 } });
    expect(answer).toEqual({ rows: [], more: false, partial: true });
    expect(reads).toBe(0);
  });

  it('should refuse with the board’s unavailable answer a read that failed for another reason', async () => {
    const search = new TaskSearch({ page: async () => err({ kind: 'failed', message: 'disk' }) });
    await expect(search.find({ q: 'x', state: 'all', limit: 5, deadline: deadlineIn(1_000) })).rejects.toBeInstanceOf(
      BoardUnavailableError,
    );
  });

  it('should halve a candidate read that comes back too large, and skip one task that alone is too large', async () => {
    const db = open();
    for (const n of [1, 2, 3, 4, 5]) put(db, boardTask({ id: `F${n}`, title: 'shared' }));
    const reads: number[] = [];
    const small = new TaskSearch({
      page: async (sql, params) => {
        const rows = db.query(sql).all(...((params ?? []) as never[]));
        if (sql.includes('FROM tasks WHERE id IN')) {
          reads.push(params?.length ?? 0);
          if ((params?.length ?? 0) > 2) return err({ kind: 'too-large', bytes: 9, cap: 1 });
        }
        return ok(rows as never);
      },
    });
    const halved = await small.find({ q: 'shared', state: 'all', limit: 10, deadline: deadlineIn(1_000) });
    expect(halved.rows.map(row => row.id).toSorted()).toEqual(['F1', 'F2', 'F3', 'F4', 'F5']);
    expect(halved.partial).toBe(false);
    expect(reads[0]).toBe(5);
    const alone = new TaskSearch({
      page: async (sql, params) =>
        sql.includes('FROM tasks WHERE id IN')
          ? err({ kind: 'too-large', bytes: 9, cap: 1 })
          : ok(db.query(sql).all(...((params ?? []) as never[])) as never),
    });
    const skipped = await alone.find({ q: 'shared', state: 'all', limit: 1, deadline: deadlineIn(1_000) });
    expect(skipped).toMatchObject({ rows: [], partial: true });
  });

  it('should hand each read what is left of ONE budget', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'shared' }));
    const seen: (number | undefined)[] = [];
    const search = new TaskSearch({
      page: async (sql, params, options) => {
        seen.push(options?.deadlineMs);
        return ok(db.query(sql).all(...((params ?? []) as never[])) as never);
      },
    });
    await search.find({ q: 'shared', state: 'all', limit: 5, deadline: deadlineIn(900) });
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.every(ms => ms !== undefined && ms > 0 && ms <= 900)).toBe(true);
  });
});

describe('the plan', () => {
  const plans = (request: Partial<TaskSearchRequest>): string[] => {
    const db = open();
    const sql = taskSearchPlans({ q: 'x', state: 'all', limit: 5, deadline: deadlineIn(1_000), ...request }, '"x"*');
    const plan = (statement: string, params: readonly unknown[]): string =>
      (db.query(`EXPLAIN QUERY PLAN ${statement}`).all(...(params as never[])) as { detail: string }[])
        .map(row => row.detail)
        .join('\n');
    return [sql.page, ...(sql.named === undefined ? [] : [sql.named])].map(statement =>
      plan(statement.sql, statement.params),
    );
  };

  it('should name the full-text index and never scan the tasks table', () => {
    for (const request of [
      {},
      { state: 'open' as const },
      { state: 'closed' as const },
      { project: 'p' },
      { closedSince: '2026-01-01T00:00:00.000Z' },
      { closedSince: '2026-01-01T00:00:00.000Z', olderOnly: true },
      { named: 'F1' },
    ]) {
      for (const plan of plans(request)) {
        expect(plan).toContain('VIRTUAL TABLE INDEX');
        expect(plan).not.toMatch(/SCAN tasks\b(?!_)/u);
      }
    }
  });

  it('should seek a topic’s key with an equality on its index, and walk the tree by `tasks_parent`', () => {
    for (const plan of plans({ topic: 'lead/A7' })) {
      expect(plan).toContain('VIRTUAL TABLE INDEX');
      expect(plan).toMatch(/SEARCH tasks USING (?:COVERING )?INDEX tasks_topic \(topic=\?\)/u);
      expect(plan).not.toMatch(/SCAN (?:tasks|c)\b(?! USING)/u);
    }
  });
});
