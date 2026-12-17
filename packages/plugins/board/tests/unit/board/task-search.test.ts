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
import { FILL_BATCH_BYTES, fillBatchOf, taskIndexBatch } from '../../../daemon/adapters/store/task-search-schema.ts';
import {
  MAX_TASK_CANDIDATES,
  TaskSearch as RealTaskSearch,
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
  /** The worker's mutate over this file: every statement of one transaction, all of it or none. */
  mutate: async (mutation: {
    readonly statements: readonly { readonly sql: string; readonly params?: readonly unknown[] }[];
  }) => {
    try {
      db.transaction(() => {
        for (const statement of mutation.statements) db.run(statement.sql, (statement.params ?? []) as never);
      })();
      return ok({ replayed: false, result: 'null', version: 1, statements: [] } as never);
    } catch (error) {
      return err({ kind: 'failed', message: String(error) } as never);
    }
  },
});
const nowhere = async (): Promise<void> => undefined;
interface Hooks {
  readonly warn?: (message: string) => void;
  readonly nowMs?: () => number;
  /** Runs at the turn the fill gives the worker back between two batches. */
  readonly pause?: () => Promise<void>;
}
/** The search's own options: a clock whose `sleep` is the test's pause, and the warning sink. */
const optionsOf = (hooks: Hooks = {}): ConstructorParameters<typeof RealTaskSearch>[1] => ({
  clock: {
    nowMs: hooks.nowMs ?? (() => 0),
    sleep: async () => await (hooks.pause ?? nowhere)(),
  },
  ...(hooks.warn === undefined ? {} : { warn: hooks.warn }),
});
type Page = (sql: string, params?: readonly unknown[], options?: { deadlineMs?: number }) => Promise<unknown>;
/**
 * A search over a stand-in for the worker's page read. The index of an empty file is built as it stands (the marker), so a test
 * of what a SEARCH does with one read need not build it; the tests of the build use {@link RealTaskSearch}.
 */
class TaskSearch extends RealTaskSearch {
  constructor(port: { readonly page: Page }) {
    super(
      {
        page: ((sql: string, params?: readonly unknown[], options?: { deadlineMs?: number }) =>
          sql.includes('tasks_fts_state')
            ? Promise.resolve(ok([{ built: 1 }]))
            : port.page(sql, params, options)) as never,
        mutate: (async () => err({ kind: 'failed', message: 'not built here' })) as never,
      },
      optionsOf(),
    );
  }
}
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

  it('should never find a task by the number of another: a task that shares a cast number with F1 changes nothing of F1', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Cobalt schedule' }));
    // A legacy row whose id no number can be cast from: it is an ordinary indexed task of its own.
    db.run(
      "INSERT INTO tasks SELECT 'F1old', 'F1old', project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped, 'Cobalt old', summary, created_at, updated_at, closed_at, archived_at, version, body, stage, topic FROM tasks WHERE id = 'F1'",
    );
    expect(ftsIds(db)).toEqual(['F1', 'F1old']);
    expect((await idsOf(db, 'cobalt')).toSorted()).toEqual(['F1', 'F1old']);
    for (const change of [
      "UPDATE tasks SET title = 'Renamed legacy' WHERE id = 'F1old'",
      "INSERT INTO card_events (card_id, seq, at, who, kind, bulk, text, data) VALUES ('F1old', 1, '2026-12-01T00:00:00.000Z', 'lead', 'note', 1, 'a note', '{}')",
      "DELETE FROM tasks WHERE id = 'F1old'",
    ]) {
      db.run(change);
      expect(await idsOf(db, 'cobalt schedule')).toEqual(['F1']);
      expect(ftsIds(db)).toContain('F1');
    }
    expect(ftsIds(db)).toEqual(['F1']);
  });

  it('should key every row by the real rowid of its own number, one per task id, and forget it with the task', async () => {
    const db = open();
    put(db, boardTask({ id: 'F2', title: 'two' }));
    put(db, boardTask({ id: 'B3', title: 'three' }));
    const rows = db
      .query(
        'SELECT n.id AS n, n.task_id AS t, f.rowid AS r FROM tasks_fts_ids n JOIN tasks_fts f ON f.rowid = n.id ORDER BY n.id',
      )
      .all() as {
      n: number;
      t: string;
      r: number;
    }[];
    expect(rows.map(row => [row.t, row.n === row.r])).toEqual([
      ['F2', true],
      ['B3', true],
    ]);
    db.run("DELETE FROM tasks WHERE id = 'F2'");
    expect(db.query('SELECT task_id FROM tasks_fts_ids').all()).toEqual([{ task_id: 'B3' }]);
  });
});

/** A file made before the index: the old statements, then the cards of that time, as they were stored, odd ones included. */
const legacyFile = (): { readonly db: Database; readonly tail: () => void } => {
  const db = new Database(':memory:');
  const at = BOARD_DB_SCHEMA.findIndex(statement => statement.includes('CREATE VIRTUAL TABLE tasks_fts'));
  for (const statement of BOARD_DB_SCHEMA.slice(0, at)) db.run(statement);
  return {
    db,
    tail: () => {
      for (const statement of BOARD_DB_SCHEMA.slice(at)) db.run(statement);
    },
  };
};
const request = (q: string, more: Partial<TaskSearchRequest> = {}): TaskSearchRequest => ({
  q,
  state: 'all',
  limit: 20,
  deadline: deadlineIn(10_000),
  ...more,
});
/** The REAL search over a file, its fill given no pauses between batches. */
const realSearch = (db: Database, hooks: Hooks = {}): RealTaskSearch =>
  new RealTaskSearch(portOf(db) as never, optionsOf(hooks));
/**
 * The ids found by the REAL search of a file whose index was never filled: its first search only STARTS the fill (and answers that
 * it is being built), the test waits for the job, and the next search answers.
 */
const builtIds = async (db: Database, q: string): Promise<string[]> => {
  const search = realSearch(db);
  await search.find(request(q));
  await search.settled();
  return (await search.find(request(q))).rows.map(row => row.id);
};
const legacyRow = (db: Database, id: string, title: string, body: string): void => {
  db.run(
    `INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped, title, summary, created_at, updated_at, version, body)
      VALUES (?, ?, 'p', 'active', 'implement', 0, 'public', 'lead', NULL, 'lead', NULL, 0, ?, '', 'a', 'a', 1, ?)`,
    [id, id, title, body],
  );
};
/** A legacy file of `count` plain tasks, `F0001`..: the ids sort the way the board does. */
const legacyTasks = (count: number): { readonly db: Database; readonly tail: () => void } => {
  const file = legacyFile();
  for (let n = 1; n <= count; n += 1) legacyRow(file.db, `F${String(n).padStart(4, '0')}`, `plain ${String(n)}`, '{}');
  file.tail();
  return file;
};
const indexed = (db: Database): number => (db.query('SELECT count(*) AS n FROM tasks_fts').get() as { n: number }).n;

describe('a file that already holds tasks when the index is added', () => {
  it('should open, and fill the index in the background, from every shape of legacy body', async () => {
    const { db, tail } = legacyFile();
    put(db, boardTask({ id: 'F1', title: 'old task', clarifications: [{ text: 'objectword', at: 'x' }] as never }));
    legacyRow(db, 'F2', 'Bare title', '{"clarifications":["legacy note"]}');
    legacyRow(
      db,
      'F3',
      'Mixed title',
      '{"clarifications":["alpha", {"text":"beta"}, {"text":7}, {"no":1}, 5, null, true, ["gamma"], {"text":{"x":"delta"}}]}',
    );
    legacyRow(db, 'F4', 'Scalar title', '{"clarifications":"just a string","ask":"plain ask","progress":"p"}');
    legacyRow(
      db,
      'F5',
      'Object title',
      '{"clarifications":{"a":"member","b":{"text":"memberobj"}},"ask":{"text":["list"]},"brief":42}',
    );
    legacyRow(db, 'F6', 'Array body', '[1, 2, "three"]');
    legacyRow(db, 'F7', 'Garbage title', '{ not json at all');
    legacyRow(db, 'F8', 'Number body', '7');
    expect(tail).not.toThrow();
    expect(await realSearch(db).find(request('old'))).toEqual({ rows: [], more: false, partial: true, building: true });
    expect(await builtIds(db, 'old')).toEqual(['F1']);
    expect(await builtIds(db, 'objectword')).toEqual(['F1']);
    expect(await builtIds(db, 'legacy')).toEqual(['F2']);
    expect(await builtIds(db, 'alpha')).toEqual(['F3']);
    expect(await builtIds(db, 'beta')).toEqual(['F3']);
    expect(await builtIds(db, 'delta')).toEqual([]);
    expect(await builtIds(db, 'string')).toEqual(['F4']);
    expect(await builtIds(db, 'member')).toEqual(['F5']);
    expect(await builtIds(db, 'memberobj')).toEqual(['F5']);
    expect(await builtIds(db, 'array')).toEqual(['F6']);
    expect(await builtIds(db, 'number')).toEqual(['F8']);
    // A body that is not JSON is the store's to quarantine: it is not searched, and nothing else is the worse for it.
    expect(await builtIds(db, 'garbage')).toEqual([]);
    expect(ftsIds(db)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F8']);
  });

  it('should keep every write working while the index is not yet filled, and fill it the same either way', async () => {
    const { db, tail } = legacyFile();
    legacyRow(db, 'F1', 'before', '{}');
    tail();
    expect(ftsIds(db)).toEqual([]);
    put(db, boardTask({ id: 'F2', title: 'after' }));
    db.run("UPDATE tasks SET title = 'before again' WHERE id = 'F1'");
    legacyRow(db, 'F3', 'garbage body', '{ nope');
    db.run("UPDATE tasks SET summary = 'touched' WHERE id = 'F3'");
    expect((await builtIds(db, 'before')).toSorted()).toEqual(['F1']);
    expect((await builtIds(db, 'after')).toSorted()).toEqual(['F2']);
    expect(ftsIds(db)).toEqual(['F1', 'F2']);
  });

  it('should NEVER fill inside a search: it answers building at once while the fill is stuck, and starts one fill only', async () => {
    const { db, tail } = legacyFile();
    legacyRow(db, 'F1', 'before', '{}');
    tail();
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let fills = 0;
    const slow = new RealTaskSearch(
      {
        page: portOf(db).page as never,
        mutate: (async (mutation: never) => {
          fills += 1;
          await gate;
          return await portOf(db).mutate(mutation);
        }) as never,
      },
      optionsOf(),
    );
    expect(await slow.find(request('before'))).toEqual({ rows: [], more: false, partial: true, building: true });
    expect(await slow.find(request('before'))).toEqual({ rows: [], more: false, partial: true, building: true });
    // The fill is blocked and the search's deadline is ten seconds: both answered at once, so neither waited for it.
    expect(fills).toBe(1);
    release();
    await slow.settled();
    expect((await slow.find(request('before'))).rows).toHaveLength(1);
    expect(fills).toBe(1);
  });

  it('should say partial, and start nothing, when even the marker cannot be read', async () => {
    const marker = new RealTaskSearch(
      {
        page: (async (sql: string) => (sql.includes('tasks_fts_state') ? err({ kind: 'busy' }) : ok([]))) as never,
        mutate: (async () => err({ kind: 'failed', message: 'must not build' })) as never,
      },
      optionsOf(),
    );
    expect(await marker.find(request('before'))).toEqual({ rows: [], more: false, partial: true });
  });

  it('should fill in batches of 200 in the board order, giving the worker back between them', async () => {
    const { db } = legacyTasks(450);
    const seen: number[] = [];
    const search = realSearch(db, { pause: async () => void seen.push(indexed(db)) });
    await search.find(request('plain'));
    await search.settled();
    // After each of the first two batches the worker was handed back: 200 then 400 tasks were indexed, never the 450 at once.
    expect(seen).toEqual([200, 400]);
    expect(indexed(db)).toBe(450);
    const numbers = db.query('SELECT task_id FROM tasks_fts_ids ORDER BY id').all() as { task_id: string }[];
    expect(numbers.map(row => row.task_id)).toEqual(numbers.map(row => row.task_id).toSorted());
    expect((await search.find(request('plain', { limit: 1 }))).rows).toHaveLength(1);
  });

  it('should index a task written while the fill runs once, whichever of the two got to it first', async () => {
    const { db } = legacyTasks(450);
    let step = 0;
    const search = realSearch(db, {
      pause: async () => {
        step += 1;
        if (step === 1) {
          // Between two batches: a task the job has not reached is touched (its trigger indexes it), and a new task is created.
          db.run("UPDATE tasks SET title = 'touched early' WHERE id = 'F0450'");
          put(db, boardTask({ id: 'F9999', title: 'created midway' }));
        }
      },
    });
    await search.find(request('plain'));
    await search.settled();
    expect(indexed(db)).toBe(451);
    expect(db.query('SELECT task_id FROM tasks_fts GROUP BY task_id HAVING count(*) > 1').all()).toEqual([]);
    expect(db.query('SELECT task_id FROM tasks_fts_ids GROUP BY task_id HAVING count(*) > 1').all()).toEqual([]);
    expect((await search.find(request('touched'))).rows.map(row => row.id)).toEqual(['F0450']);
    expect((await search.find(request('midway'))).rows.map(row => row.id)).toEqual(['F9999']);
  });

  it('should say building, never throw, and start again later where it stopped, when a batch fails', async () => {
    const { db } = legacyTasks(450);
    const warnings: string[] = [];
    let clock = 1_000;
    let batches = 0;
    const flaky = new RealTaskSearch(
      {
        page: portOf(db).page as never,
        mutate: (async (mutation: never) => {
          batches += 1;
          return batches === 2 ? err({ kind: 'failed', message: 'disk full' }) : await portOf(db).mutate(mutation);
        }) as never,
      },
      optionsOf({ nowMs: () => clock, warn: message => void warnings.push(message) }),
    );
    expect(await flaky.find(request('plain'))).toMatchObject({ partial: true, building: true });
    await flaky.settled();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('could not be filled');
    expect(indexed(db)).toBe(200);
    // Within the retry delay a search starts nothing; after it the job goes on from the 200th task, not from the first.
    expect(await flaky.find(request('plain'))).toMatchObject({ building: true });
    await flaky.settled();
    expect(batches).toBe(2);
    clock += 31_000;
    expect(await flaky.find(request('plain'))).toMatchObject({ building: true });
    await flaky.settled();
    expect(batches).toBe(4);
    expect(indexed(db)).toBe(450);
    expect((await flaky.find(request('plain'))).rows).toHaveLength(20);
  });

  it('should fail the job, not the search, when the fill cannot even read where it is', async () => {
    const { db } = legacyTasks(3);
    const warnings: string[] = [];
    const unreadable = new RealTaskSearch(
      {
        page: (async (sql: string, params?: readonly unknown[]) =>
          sql.includes('IN (?, ?)') ? err({ kind: 'busy' }) : await portOf(db).page(sql, params)) as never,
        mutate: portOf(db).mutate as never,
      },
      optionsOf({ warn: message => void warnings.push(message) }),
    );
    expect(await unreadable.find(request('plain'))).toMatchObject({ partial: true, building: true });
    await unreadable.settled();
    expect(warnings[0]).toContain('could not be read');
    expect(indexed(db)).toBe(0);
  });

  it('should find the state it was stopped in, and do nothing when the marker says the index is whole', async () => {
    const { db } = legacyTasks(3);
    db.run("INSERT INTO tasks_fts_state (name, value) VALUES ('built', '1')");
    let mutations = 0;
    const search = new RealTaskSearch(
      {
        // The search's own marker read sees nothing, so it starts the job; the job reads the marker and stops.
        page: (async (sql: string, params?: readonly unknown[]) =>
          sql.includes('LIMIT 1') ? ok([]) : await portOf(db).page(sql, params)) as never,
        mutate: (async () => {
          mutations += 1;
        }) as never,
      },
      optionsOf(),
    );
    await search.find(request('plain'));
    await search.settled();
    expect(mutations).toBe(0);
    expect((await search.find(request('plain'))).rows).toHaveLength(0);
  });

  it('should fill one batch the same twice, and repair an index that lost its rows', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Rebuild marmot' }));
    put(db, boardTask({ id: 'F2', title: 'Rebuild other' }));
    const run = (): void => {
      for (const statement of taskIndexBatch('', undefined, true)) db.run(statement.sql, statement.params as never);
    };
    run();
    run();
    expect((await idsOf(db, 'rebuild')).toSorted()).toEqual(['F1', 'F2']);
    db.run('DELETE FROM tasks_fts');
    expect(await idsOf(db, 'rebuild')).toEqual([]);
    run();
    expect(await idsOf(db, 'marmot')).toEqual(['F1']);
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
    expect(hits.rows[1]?.flong).toBe(0);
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
    const namedLate = await flaky(sql => sql.includes('AND rowid = (SELECT')).find(request);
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

/** A long text of distinct words, so its index cost follows its length (a repeated phrase hides what a long brief costs). */
const longText = (words: number, seed = 1): string =>
  Array.from({ length: words }, (_, k) => `w${((k * 7919 + seed) % 100003).toString(36)}`).join(' ');

describe('the fill is bounded by WORK, not by the number of tasks', () => {
  it('should take at most FILL_BATCH_BYTES of text in one batch, whatever the number of tasks, and a task longer than that alone', () => {
    const row = (idk: string, weight: number) => ({ idk, weight });
    expect(fillBatchOf([])).toEqual([]);
    expect(fillBatchOf([row('a', 10), row('b', 10)])).toEqual([row('a', 10), row('b', 10)]);
    const half = FILL_BATCH_BYTES / 2;
    expect(fillBatchOf([row('a', half), row('b', half), row('c', 1)]).map(r => r.idk)).toEqual(['a', 'b']);
    expect(fillBatchOf([row('a', FILL_BATCH_BYTES * 4), row('b', 1)]).map(r => r.idk)).toEqual(['a']);
  });

  it('should hand the worker back after every few long briefs, never after 200 of them: a point read waits for one bounded batch', async () => {
    const { db, tail } = legacyFile();
    // 60 tasks with a 60,000-character brief each: 200 of them in one batch would be 12 MB of text in one transaction.
    for (let n = 1; n <= 60; n += 1)
      legacyRow(
        db,
        `F${String(n).padStart(4, '0')}`,
        `long ${String(n)}`,
        JSON.stringify({ brief: longText(8_000, n) }),
      );
    tail();
    const seen: number[] = [];
    const search = realSearch(db, { pause: async () => void seen.push(indexed(db)) });
    await search.find(request('long'));
    await search.settled();
    const steps = seen.map((count, at) => count - (seen[at - 1] ?? 0));
    expect(indexed(db)).toBe(60);
    expect(steps.length).toBeGreaterThan(10);
    // Each batch indexed at most FILL_BATCH_BYTES of brief (60,000 characters a task: three at the most), and never 200 tasks.
    expect(Math.max(...steps)).toBeLessThanOrEqual(Math.max(1, Math.floor(FILL_BATCH_BYTES / 60_000)) + 1);
    expect((await search.find(request('long', { limit: 1 }))).rows).toHaveLength(1);
  });

  it('should still fill short tasks 200 to a batch', async () => {
    const { db } = legacyTasks(450);
    const seen: number[] = [];
    const search = realSearch(db, { pause: async () => void seen.push(indexed(db)) });
    await search.find(request('plain'));
    await search.settled();
    expect(seen).toEqual([200, 400]);
  });
});

describe('a long text is never cut here: a candidate carries a short text whole and nothing of a long one', () => {
  const brief = `${longText(1_500)} sunflowerdiagram ${'x'.repeat(70_000)} ${longText(1_500, 7)}`;

  it('should say a task is long, carry no text of it, and still find it by a word in its long text', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Plain', brief }));
    put(db, boardTask({ id: 'F2', title: 'Short one', brief: 'sunflowerdiagram in a short brief' }));
    const hits = await find(db, 'sunflowerdiagram');
    expect(hits.partial).toBe(false);
    const long = hits.rows.find(row => row.id === 'F1');
    const short = hits.rows.find(row => row.id === 'F2');
    expect(long).toMatchObject({ fbody: '', flong: 1 });
    expect(short?.fbody).toContain('sunflowerdiagram in a short brief');
    expect(short?.flong).toBe(0);
  });

  it('should read the whole text of the tasks of a page, uncut', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Plain', brief }));
    const texts = await new TaskSearch(portOf(db)).texts(['F1', 'F9'], deadlineIn(10_000));
    expect([...texts.keys()]).toEqual(['F1']);
    expect(texts.get('F1')?.fbody).toContain(brief);
  });

  it('should halve a read of texts that comes back too large, and leave out one text that alone is too large', async () => {
    const db = open();
    for (const n of [1, 2, 3]) put(db, boardTask({ id: `F${n}`, title: 'shared', brief: `word ${n}` }));
    const sizes: number[] = [];
    const halving = new TaskSearch({
      page: async (sql, params) => {
        sizes.push(params?.length ?? 0);
        return (params?.length ?? 0) > 1
          ? err({ kind: 'too-large', bytes: 9, cap: 1 })
          : ok(db.query(sql).all(...((params ?? []) as never[])) as never);
      },
    });
    const texts = await halving.texts(['F1', 'F2', 'F3'], deadlineIn(10_000));
    expect([...texts.keys()].toSorted()).toEqual(['F1', 'F2', 'F3']);
    expect(sizes[0]).toBe(3);
    const alone = new TaskSearch({ page: async () => err({ kind: 'too-large', bytes: 9, cap: 1 }) });
    expect((await alone.texts(['F1'], deadlineIn(10_000))).size).toBe(0);
    const late = new TaskSearch({ page: async () => err({ kind: 'timeout' }) });
    expect((await late.texts(['F1'], deadlineIn(10_000))).size).toBe(0);
  });
});
