/**
 * Work wiring E22, the board's full-text index on an in-memory file: a write only MARKS a task, the job masks the whole text of every
 * field with the vault and writes only masked text into `tasks_fts`, and a search judges nothing: it finds by words with its filters,
 * keeps ONE window and ONE order for every page, answers `partial` instead of an error when a read is late, says `building` while
 * the index cannot be trusted, and every statement names the index.
 */
import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { INDEX_BATCH_BYTES, deadlineIn, err, ok } from '@ferretry/std';
import { BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import type { Task } from '../../../contract/index.ts';
import { BOARD_DB_SCHEMA } from '../../../daemon/adapters/store/board-db-schema.ts';
import {
  RESEED_PAGE,
  dirtyPage,
  reseedChunk,
  versionStatement,
} from '../../../daemon/adapters/store/task-search-schema.ts';
import { INSERT_TASK_SQL } from '../../../daemon/adapters/store/board-db-sql.ts';
import { cardParams, cardRow } from '../../../daemon/adapters/store/card-rows.ts';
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
/** A vault that knows `secrets` (read at each use, so a secret pushed onto the list changes what is masked AND the saved-secrets version). */
const vault = (secrets: readonly string[] = []): ConstructorParameters<typeof RealTaskSearch>[1]['mask'] => {
  const mask = (text: string): string => secrets.reduce((out, secret) => out.split(secret).join('[masked]'), text);
  return {
    read: async fn =>
      await fn({
        text: mask,
        textAsync: async (text: string) => mask(text),
      } as never),
    version: async () => `v${String(secrets.length)}:${secrets.join('\u0000')}`,
  };
};
const nowhere = async (): Promise<void> => undefined;
interface Hooks {
  readonly warn?: (message: string) => void;
  readonly nowMs?: () => number;
  /** The values the vault masks, read at every use. */
  readonly secrets?: string[];
  /** Runs at the turn the job gives the worker back between two batches. */
  readonly pause?: () => Promise<void>;
  /** The retry timers of a failed job: they fire only when the test says so. */
  readonly timers?: Timers;
}
/** The clock's sleeps of a delay: held until `fire`, rejected when their signal aborts (what the real clock does), never real time. */
class Timers {
  #waiting: { resolve: () => void; live: boolean }[] = [];
  sleep(signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const entry = { resolve, live: true };
      this.#waiting.push(entry);
      signal?.addEventListener('abort', () => {
        entry.live = false;
        reject(signal.reason);
      });
    });
  }
  /** How many are waiting. */
  get live(): number {
    return this.#waiting.filter(entry => entry.live).length;
  }
  /** Ends every waiting sleep, then gives the turns their sleepers' continuations need (the job starts in one of them). */
  async fire(): Promise<void> {
    for (const entry of this.#waiting.splice(0)) if (entry.live) entry.resolve();
    await Bun.sleep(0);
  }
}
/** The search's own options: a clock whose `sleep` is the test's pause, the vault, and the warning sink. */
const optionsOf = (hooks: Hooks = {}): ConstructorParameters<typeof RealTaskSearch>[1] => ({
  clock: {
    nowMs: hooks.nowMs ?? (() => 0),
    // A delay of nothing is the job giving the worker back between batches; any other is the pause of a failed job.
    sleep: async (delay: number, signal?: AbortSignal) =>
      delay === 0 ? await (hooks.pause ?? nowhere)() : await (hooks.timers ?? new Timers()).sleep(signal),
  },
  mask: vault(hooks.secrets),
  ...(hooks.warn === undefined ? {} : { warn: hooks.warn }),
});
type Page = (sql: string, params?: readonly unknown[], options?: { deadlineMs?: number }) => Promise<unknown>;
/**
 * A search over a stand-in for the worker's page read. The index of an empty file is built as it stands (the state read answers the
 * vault's fingerprint), so a test of what a SEARCH does with one read need not build it; the tests of the job use {@link RealTaskSearch}.
 */
class TaskSearch extends RealTaskSearch {
  constructor(port: { readonly page: Page }) {
    super(
      {
        page: ((sql: string, params?: readonly unknown[], options?: { deadlineMs?: number }) =>
          sql.includes('tasks_fts_state')
            ? Promise.resolve(ok([{ fp: 'v0:', stale: 0, dirty: 0 }]))
            : port.page(sql, params, options)) as never,
        mutate: (async () => err({ kind: 'failed', message: 'not built here' })) as never,
      },
      optionsOf(),
    );
  }
}
const request = (q: string, more: Partial<TaskSearchRequest> = {}): TaskSearchRequest => ({
  q,
  state: 'all',
  limit: 20,
  deadline: deadlineIn(10_000),
  ...more,
});
/** The REAL search over a file, its job given no pauses between batches. */
const realSearch = (db: Database, hooks: Hooks = {}): RealTaskSearch =>
  new RealTaskSearch(portOf(db) as never, optionsOf(hooks));
/** The index of a file made current: the job run to its end (a search never runs it). */
const indexedBy = async (db: Database, hooks: Hooks = {}): Promise<RealTaskSearch> => {
  const search = realSearch(db, hooks);
  search.kick();
  await search.settled();
  return search;
};
const find = async (db: Database, q: string, more: Partial<TaskSearchRequest> = {}) =>
  await (await indexedBy(db)).find(request(q, more));
const idsOf = async (db: Database, q: string, more: Partial<TaskSearchRequest> = {}): Promise<string[]> =>
  (await find(db, q, more)).rows.map(row => row.id);
const ftsIds = (db: Database): string[] =>
  (db.query('SELECT task_id AS id FROM tasks_fts ORDER BY task_id').all() as { id: string }[]).map(row => row.id);
const marks = (db: Database): { task_id: string; ver: number; stale: number }[] =>
  db.query('SELECT task_id, ver, stale FROM tasks_fts_dirty ORDER BY task_id').all() as never;
const indexed = (db: Database): number => (db.query('SELECT count(*) AS n FROM tasks_fts').get() as { n: number }).n;
const held = (db: Database, word: string): number =>
  (db.query('SELECT count(*) AS n FROM tasks_fts WHERE tasks_fts MATCH ?').get(`"${word}"`) as { n: number }).n;

describe('a write marks, the job indexes', () => {
  it('should only MARK a task when it is written: no text enters the index until the job has masked it', () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Speed up file sync', brief: 'the zebra cache' }));
    expect(indexed(db)).toBe(0);
    expect(marks(db)).toEqual([{ task_id: 'F1', ver: 1, stale: 0 }]);
    db.run("UPDATE tasks SET title = 'Speed up sync' WHERE id = 'F1'");
    db.run(
      "INSERT INTO card_events (card_id, seq, at, who, kind, bulk, text, data) VALUES ('F1', 1, '2026-12-01T00:00:00.000Z', 'lead', 'note', 1, 'a note', '{}')",
    );
    expect(marks(db)).toEqual([{ task_id: 'F1', ver: 3, stale: 0 }]);
    expect(indexed(db)).toBe(0);
  });

  it('should index a new task and find it by title, ask, brief and id', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Speed up file sync', brief: 'the zebra cache' }));
    put(db, boardTask({ id: 'B2', title: 'Other thing' }));
    expect(await idsOf(db, 'sync')).toEqual(['F1']);
    expect(await idsOf(db, 'zebr')).toEqual(['F1']);
    expect((await idsOf(db, 'build board')).toSorted()).toEqual(['B2', 'F1']);
    expect(await idsOf(db, '&B2')).toEqual(['B2']);
    expect(await idsOf(db, 'nothing here')).toEqual([]);
    expect(marks(db)).toEqual([]);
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
    expect(await idsOf(db, 'alpha')).toEqual(['F1']);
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
    await indexedBy(db);
    expect(ftsIds(db)).toEqual(['F1']);
    db.run("UPDATE tasks SET archived_at = '2026-12-01T00:00:00.000Z' WHERE id = 'F1'");
    await indexedBy(db);
    expect(ftsIds(db)).toEqual([]);
    db.run("UPDATE tasks SET archived_at = NULL WHERE id = 'F1'");
    await indexedBy(db);
    expect(ftsIds(db)).toEqual(['F1']);
    db.run("DELETE FROM tasks WHERE id = 'F1'");
    expect(ftsIds(db)).toEqual([]);
    expect(marks(db)).toEqual([]);
  });

  it('should never find a task by the number of another: a task that shares a cast number with F1 changes nothing of F1', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Cobalt schedule' }));
    // A legacy row whose id no number can be cast from: it is an ordinary indexed task of its own.
    db.run(
      "INSERT INTO tasks SELECT 'F1old', 'F1old', project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped, 'Cobalt old', summary, created_at, updated_at, closed_at, archived_at, version, body, stage, topic, intent FROM tasks WHERE id = 'F1'",
    );
    await indexedBy(db);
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
    await indexedBy(db);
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
      ['B3', true],
      ['F2', true],
    ]);
    db.run("DELETE FROM tasks WHERE id = 'F2'");
    expect(db.query('SELECT task_id FROM tasks_fts_ids').all()).toEqual([{ task_id: 'B3' }]);
  });

  it('should write under the version it read: a task changed meanwhile keeps its newer mark and is indexed once more', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'alpha' }));
    let changed = false;
    const search = new RealTaskSearch(
      {
        page: portOf(db).page as never,
        mutate: (async (mutation: never) => {
          // Between the job's read and its write the task is changed: the write must find the version moved.
          if (!changed) {
            changed = true;
            db.run("UPDATE tasks SET title = 'bravo' WHERE id = 'F1'");
          }
          return await portOf(db).mutate(mutation);
        }) as never,
      },
      optionsOf(),
    );
    search.kick();
    await search.settled();
    expect(await idsOf(db, 'alpha')).toEqual([]);
    expect(await idsOf(db, 'bravo')).toEqual(['F1']);
    expect(marks(db)).toEqual([]);
  });
});

describe('the index holds the vault’s MASKED text only', () => {
  const key = 'sk-live-0123456789abcdef';

  it('should mask the whole text of every field before it is written, so the secret is in no row, a neighbour of it is kept, and a search for it finds nothing', async () => {
    const db = open();
    // A secret deep in a very long brief, split by nothing: the old cut would have landed in or beside it.
    put(
      db,
      boardTask({
        id: 'F1',
        title: `Title with ${key}`,
        brief: `${'filler '.repeat(20_000)}the key is ${key} neighbourword`,
      }),
    );
    const search = await indexedBy(db, { secrets: [key] });
    expect(held(db, key)).toBe(0);
    expect(held(db, 'sk')).toBe(0);
    expect(held(db, 'neighbourword')).toBe(1);
    expect((await search.find(request(key))).rows).toEqual([]);
    expect((await search.find(request('neighbourword'))).rows.map(row => row.id)).toEqual(['F1']);
    const excerpt = (await search.excerpts(['F1'], 'neighbourword', deadlineIn(5_000))).get('F1');
    expect(excerpt?.fbody).toContain('neighbourword');
    expect(excerpt?.fbody).not.toContain(key);
  });

  it('should keep a word that only looks like a secret, when the secret is another one', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Greek μέσος', brief: 'plain' }));
    expect(await idsOf(db, 'μέσος')).toEqual(['F1']);
    const other = realSearch(db, { secrets: ['μέσοσ'] });
    other.kick();
    await other.settled();
    // The mask replaced only the secret's own token: the other word, folded differently in JavaScript and SQLite, is still found.
    expect((await other.find(request('μέσος'))).rows.map(row => row.id)).toEqual(['F1']);
  });
});

/** A file made before the index: the old statements, then the cards of that time, as they were stored, odd ones included. */
const legacyFile = (): { readonly db: Database; readonly tail: () => void } => {
  const db = new Database(':memory:');
  const at = BOARD_DB_SCHEMA.findIndex(statement => statement.includes('CREATE VIRTUAL TABLE tasks_fts'));
  // A task the store writes carries every column of the card row: the one column appended after the search schema (the open-intent flag)
  // is part of the file this test builds, so the rows it puts through the store's own insert land; the rest of the tail is applied later.
  const column = (statement: string): boolean => statement.includes('ADD COLUMN intent');
  for (const statement of [...BOARD_DB_SCHEMA.slice(0, at), ...BOARD_DB_SCHEMA.filter(column)]) db.run(statement);
  return {
    db,
    tail: () => {
      for (const statement of BOARD_DB_SCHEMA.slice(at).filter(each => !column(each))) db.run(statement);
    },
  };
};
/**
 * The ids found by the REAL search of a file whose index was never built: its first search only STARTS the job (and answers that the
 * index is being built), the test waits for the job, and the next search answers.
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
const BUILDING = { rows: [], more: false, partial: true, building: true as const };

describe('a file that already holds tasks when the index is added', () => {
  it('should open, and index in the background, from every shape of legacy body', async () => {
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
    expect(await realSearch(db).find(request('old'))).toEqual(BUILDING);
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

  it('should keep every write working while the index is not yet built, and build it the same either way', async () => {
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

  it('should NEVER index inside a search: it answers building at once while the job is stuck, and starts one job only', async () => {
    const { db, tail } = legacyFile();
    legacyRow(db, 'F1', 'before', '{}');
    tail();
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let writes = 0;
    const slow = new RealTaskSearch(
      {
        page: portOf(db).page as never,
        mutate: (async (mutation: never) => {
          writes += 1;
          await gate;
          return await portOf(db).mutate(mutation);
        }) as never,
      },
      optionsOf(),
    );
    expect(await slow.find(request('before'))).toEqual(BUILDING);
    expect(await slow.find(request('before'))).toEqual(BUILDING);
    await new Promise(resolve => setTimeout(resolve, 20));
    // The job is blocked and the search's deadline is ten seconds: both answered at once, so neither waited for it.
    expect(writes).toBe(1);
    release();
    await slow.settled();
    expect((await slow.find(request('before'))).rows).toHaveLength(1);
  });

  it('should say partial, and start nothing, when even the state cannot be read', async () => {
    const marker = new RealTaskSearch(
      {
        page: (async (sql: string) => (sql.includes('tasks_fts_state') ? err({ kind: 'busy' }) : ok([]))) as never,
        mutate: (async () => err({ kind: 'failed', message: 'must not build' })) as never,
      },
      optionsOf(),
    );
    expect(await marker.find(request('before'))).toEqual({ rows: [], more: false, partial: true });
  });

  it('should index in batches of 200 in the board order, giving the worker back between them', async () => {
    const { db } = legacyTasks(450);
    const seen: number[] = [];
    const search = await indexedBy(db, { pause: async () => void seen.push(indexed(db)) });
    // The worker was handed back after each of the three reseed chunks (nothing indexed yet), then after each batch: 200, 400, the last 50; never the 450 at once.
    expect(seen).toEqual([0, 0, 0, 200, 400, 450]);
    const numbers = db.query('SELECT task_id FROM tasks_fts_ids ORDER BY id').all() as { task_id: string }[];
    expect(numbers.map(row => row.task_id)).toEqual(numbers.map(row => row.task_id).toSorted());
    expect((await search.find(request('plain', { limit: 1 }))).rows).toHaveLength(1);
  });

  it('should index a task written while the job runs once, whichever of the two got to it first', async () => {
    const { db } = legacyTasks(450);
    let step = 0;
    const search = realSearch(db, {
      pause: async () => {
        step += 1;
        if (step === 1) {
          // Between two batches: a task the job has not reached is touched, and a new task is created.
          db.run("UPDATE tasks SET title = 'touched early' WHERE id = 'F0450'");
          put(db, boardTask({ id: 'F9999', title: 'created midway' }));
        }
      },
    });
    search.kick();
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
    const timers = new Timers();
    let writes = 0;
    const flaky = new RealTaskSearch(
      {
        page: portOf(db).page as never,
        mutate: (async (mutation: never) => {
          writes += 1;
          // 450 tasks are marked in three chunks and the version is recorded (four writes); then the first batch, and the next fails.
          return writes === 6 ? err({ kind: 'failed', message: 'disk full' }) : await portOf(db).mutate(mutation);
        }) as never,
      },
      optionsOf({ timers, warn: message => void warnings.push(message) }),
    );
    expect(await flaky.find(request('plain'))).toEqual(BUILDING);
    await flaky.settled();
    expect(warnings).toEqual([
      'the task search index could not be kept current: a batch of the task search index failed: failed',
    ]);
    expect(indexed(db)).toBe(200);
    // Within the retry delay a search starts nothing; at its end the job goes on by itself from the 200th task, not from the first.
    expect(await flaky.find(request('plain'))).toEqual(BUILDING);
    await flaky.settled();
    expect(writes).toBe(6);
    expect(timers.live).toBe(1);
    await timers.fire();
    await flaky.settled();
    expect(indexed(db)).toBe(450);
    expect(timers.live).toBe(0);
    expect((await flaky.find(request('plain'))).rows).toHaveLength(20);
  });

  it('should fail the job, not the search, when the job cannot read its tasks, and say so when the failure is not an Error', async () => {
    const { db } = legacyTasks(3);
    const warnings: string[] = [];
    const unreadable = new RealTaskSearch(
      {
        page: (async (sql: string, params?: readonly unknown[]) =>
          sql.includes('FROM tasks r WHERE r.id IN')
            ? err({ kind: 'busy' })
            : await portOf(db).page(sql, params)) as never,
        mutate: portOf(db).mutate as never,
      },
      optionsOf({ warn: message => void warnings.push(message) }),
    );
    expect(await unreadable.find(request('plain'))).toEqual(BUILDING);
    await unreadable.settled();
    expect(warnings[0]).toContain('could not read its tasks');
    expect(indexed(db)).toBe(0);
    const strange = new RealTaskSearch(portOf(db) as never, {
      ...optionsOf({ warn: message => void warnings.push(message) }),
      mask: {
        ...vault(),
        read: async () => {
          throw 'vault locked';
        },
      },
    });
    strange.kick();
    await strange.settled();
    expect(warnings.at(-1)).toBe('the task search index could not be kept current: vault locked');
    // Not a failure of the search but of the job; a read with no state to read says the same to the search.
    expect(warnings).toHaveLength(2);
  });

  it('should read what the index is under from the state, and be quiet when nothing is behind', async () => {
    const { db } = legacyTasks(3);
    const search = await indexedBy(db);
    let writes = 0;
    const quiet = new RealTaskSearch(
      {
        page: portOf(db).page as never,
        mutate: (async () => {
          writes += 1;
        }) as never,
      },
      optionsOf(),
    );
    quiet.kick();
    await quiet.settled();
    expect(writes).toBe(0);
    expect((await search.find(request('plain'))).rows).toHaveLength(3);
  });

  it('should read a task that does not fit the worker’s page in halves, and one that alone does not in slices: its whole text is masked and indexed', async () => {
    const db = open();
    // Three tasks of 4 KB make ONE batch (a batch is at most INDEX_BATCH_BYTES of text), too large for the page together.
    const tail = `${'x'.repeat(4_000)} lastwordofthebrief`;
    for (const n of [1, 2, 3])
      put(db, boardTask({ id: `F${n}`, title: `Heavy ${n}`, brief: `${'y'.repeat(100)} ${tail}${n}` }));
    const sizes: number[] = [];
    const small = new RealTaskSearch(
      {
        page: (async (sql: string, params?: readonly unknown[]) => {
          if (sql.includes('FROM tasks r WHERE r.id IN') && sql.includes('json_extract')) {
            sizes.push(params?.length ?? 0);
            return err({ kind: 'too-large', bytes: 9, cap: 1 });
          }
          return await portOf(db).page(sql, params);
        }) as never,
        mutate: portOf(db).mutate as never,
      },
      optionsOf(),
    );
    small.kick();
    await small.settled();
    // The batch was halved down to one task at a time, and each was read whole in slices.
    expect(sizes.slice(0, 5)).toEqual([3, 2, 1, 1, 1]);
    expect(indexed(db)).toBe(3);
    expect((await small.find(request('lastwordofthebrief2'))).rows.map(row => row.id)).toEqual(['F2']);
  });

  it('should keep what follows a NUL when a task is read in slices, in a long field and in a short field of an oversized task', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Quartz long', brief: `${'界'.repeat(30_000)} \u0000\nvisiblequartztail` }));
    put(db, boardTask({ id: 'F2', title: 'Before\u0000 visibleazalea', brief: 'x'.repeat(40_000) }));
    const small = new RealTaskSearch(
      {
        page: (async (sql: string, params?: readonly unknown[]) =>
          sql.includes('FROM tasks r WHERE r.id IN') && sql.includes('json_extract')
            ? err({ kind: 'too-large', bytes: 9, cap: 1 })
            : await portOf(db).page(sql, params)) as never,
        mutate: portOf(db).mutate as never,
      },
      optionsOf(),
    );
    small.kick();
    await small.settled();
    expect((await small.find(request('visiblequartztail'))).rows.map(row => row.id)).toEqual(['F1']);
    expect((await small.find(request('visibleazalea'))).rows.map(row => row.id)).toEqual(['F2']);
  });

  it('should leave a task that was deleted while its text was read in slices out, and say nothing of it', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Gone soon' }));
    const small = new RealTaskSearch(
      {
        page: (async (sql: string, params?: readonly unknown[]) => {
          if (sql.includes('FROM tasks r WHERE r.id IN') && sql.includes('json_extract'))
            return err({ kind: 'too-large', bytes: 9, cap: 1 });
          // The metadata read finds the task gone.
          if (sql.includes('FROM tasks r WHERE r.id IN')) return ok([]);
          return await portOf(db).page(sql, params);
        }) as never,
        mutate: portOf(db).mutate as never,
      },
      optionsOf(),
    );
    small.kick();
    await small.settled();
    expect(indexed(db)).toBe(0);
    expect(marks(db)).toEqual([]);
  });
});

describe('a value the vault learns', () => {
  const key = 'tapir-secret-value-77';

  it('should make every task stale: building until the job has masked them again, and the value is then in no row and no hit', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Tapir notes', brief: `the key is ${key} and nothing else` }));
    const secrets: string[] = [];
    const search = await indexedBy(db, { secrets });
    expect((await search.find(request('tapir'))).rows.map(row => row.id)).toEqual(['F1']);
    expect(held(db, 'tapir')).toBe(1);
    expect(held(db, 'secret')).toBe(1);
    secrets.push(key);
    // The values moved: the index is not trusted, nothing is shown, and the job is started.
    expect(await search.find(request('tapir'))).toEqual(BUILDING);
    await search.settled();
    expect(marks(db)).toEqual([]);
    const done = await search.find(request('tapir'));
    expect(done.rows.map(row => row.id)).toEqual(['F1']);
    expect(done.building).toBeUndefined();
    expect(held(db, 'secret')).toBe(0);
    expect((await search.find(request(key))).rows).toEqual([]);
  });

  it('should make a search that was already reading building, never a hit, when the vault learns it before the search answers', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Numbat pending', brief: `holding ${key}` }));
    const secrets: string[] = [];
    await indexedBy(db, { secrets });
    let learned = false;
    const late = new RealTaskSearch(
      {
        page: (async (sql: string, params?: readonly unknown[]) => {
          // The candidates are read, then the vault learns the value before the search names the values it holds.
          if (sql.includes('FROM tasks WHERE id IN') && !learned) {
            learned = true;
            secrets.push(key);
          }
          return await portOf(db).page(sql, params);
        }) as never,
        mutate: portOf(db).mutate as never,
      },
      optionsOf({ secrets }),
    );
    expect(await late.find(request('numbat'))).toEqual(BUILDING);
    await late.settled();
    expect((await late.find(request('numbat'))).rows.map(row => row.id)).toEqual(['F1']);
    expect(held(db, 'holding')).toBe(1);
    expect(held(db, 'tapir')).toBe(0);
  });

  it('should keep answering from the last masked rows while a write waits for the job, and the job brings the write in', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Quokka before' }));
    const search = await indexedBy(db);
    put(db, boardTask({ id: 'F2', title: 'Quokka after' }));
    const during = await search.find(request('quokka'));
    expect(during.building).toBeUndefined();
    expect(during.rows.map(row => row.id)).toEqual(['F1']);
    await search.settled();
    expect((await search.find(request('quokka'))).rows.map(row => row.id).toSorted()).toEqual(['F1', 'F2']);
  });

  it('should complete both version reads in order, returning F1 hydrated with 24 ms remaining', async () => {
    let left = 1_000;
    let checks = 0;
    const hydrated = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const search = new RealTaskSearch(
      {
        page: (async (sql: string) => {
          if (sql.includes('tasks_fts_state')) return ok([{ fp: 'v1', stale: 0, dirty: 0 }]);
          if (sql.includes('bm25(')) return ok([{ id: 'F1', rank: -1 }]);
          left = 24;
          hydrated.resolve();
          await release.promise;
          return ok([
            {
              id: 'F1',
              title: 'Quartz plan',
              summary: '',
              project: 'P1',
              dropped: 0,
              category: 'active',
              updated_at: '2026-12-10T12:00:00.000Z',
            },
          ]);
        }) as never,
      } as never,
      {
        ...optionsOf(),
        mask: {
          ...vault(),
          version: async () => {
            checks++;
            return 'v1';
          },
        },
      },
    );
    const response = search.find({ ...request('quartz'), deadline: { remainingMs: () => left } });
    await hydrated.promise;
    expect(checks).toBe(1);
    release.resolve();
    const answer = await response;
    expect(answer.rows.map(row => row.id)).toEqual(['F1']);
    expect(answer.partial).toBe(false);
    expect(checks).toBe(2);
  });

  it('should await a gated version before continuing: the service owns the whole-call deadline', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Pika gate' }));
    await indexedBy(db);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const base = vault();
    const search = new RealTaskSearch(portOf(db) as never, {
      ...optionsOf(),
      mask: {
        ...base,
        version: async () => {
          entered.resolve();
          await release.promise;
          return (await base.version?.()) ?? '';
        },
      },
    });
    const response = search.find(request('pika'));
    await entered.promise;
    release.resolve();
    expect((await response).rows.map(row => row.id)).toEqual(['F1']);
  });

  it('should stay building, with no hits, when a durable mask source cannot say what it holds', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Pika one' }));
    await indexedBy(db);
    const closed = new RealTaskSearch(portOf(db) as never, {
      ...optionsOf(),
      mask: {
        read: async () => {
          throw new Error('locked');
        },
        version: async () => {
          throw new Error('locked');
        },
      },
    });
    expect(await closed.find(request('pika'))).toEqual(BUILDING);
    await closed.settled();
    const silent = new RealTaskSearch(portOf(db) as never, {
      ...optionsOf(),
      mask: {
        read: async () => {
          throw 'plain words';
        },
        version: async () => {
          throw 'plain words';
        },
      },
    });
    expect(await silent.find(request('pika'))).toEqual(BUILDING);
    await silent.settled();
  });

  it('should discard hydrated rows if the durable mask source becomes unavailable at final validation', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Pika one' }));
    await indexedBy(db);
    const base = vault();
    let reads = 0;
    const search = new RealTaskSearch(portOf(db) as never, {
      ...optionsOf(),
      mask: {
        ...base,
        version: async () => {
          if (++reads === 2) throw new Error('declared source unavailable');
          return (await base.version?.()) ?? '';
        },
      },
    });
    expect(await search.find(request('pika'))).toEqual(BUILDING);
    await search.settled();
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

  it('should rank a title match above a match in the brief, give the rows the answer needs, and carry no text of the long fields', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Other', brief: 'mentions cache once' }));
    put(db, boardTask({ id: 'F2', title: 'cache layer' }));
    const hits = await find(db, 'cache');
    expect(hits.rows.map(row => row.id)).toEqual(['F2', 'F1']);
    expect(hits).toMatchObject({ more: false, partial: false });
    expect(hits.rows[1]).toMatchObject({ id: 'F1', title: 'Other', owner: 'lead', dropped: 0 });
    expect(Object.keys(hits.rows[1] ?? {})).not.toEqual(expect.arrayContaining(['fbody', 'fnotes', 'flong']));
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
    await indexedBy(db);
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

  it('should filter by a BARE topic id: its top tasks under whatever ferret’s key, their children, and no other topic’s', async () => {
    const db = open();
    // An owner-raised topic A1 whose task names it under the key of a ferret ('lead'); the same topic named under another ferret's key.
    put(db, workTask({ stage: 'spec', topic: { ferret: 'lead', id: 'A1' } }, { id: 'F1', title: 'Gnu alpha' }));
    put(db, workTask({ stage: 'spec', topic: { ferret: 'other', id: 'A1' } }, { id: 'F2', title: 'Gnu beta' }));
    put(db, boardTask({ id: 'F3', title: 'Gnu child', parent: { id: 'F1', machineId: boardTask().machineId } }));
    put(db, workTask({ stage: 'spec', topic: { ferret: 'lead', id: 'A12' } }, { id: 'F4', title: 'Gnu twelve' }));
    put(db, boardTask({ id: 'F5', title: 'Gnu stranger' }));
    expect((await idsOf(db, 'gnu', { topic: 'A1' })).toSorted()).toEqual(['F1', 'F2', 'F3']);
    expect(await idsOf(db, 'gnu', { topic: 'A12' })).toEqual(['F4']);
    expect(await idsOf(db, 'gnu', { topic: 'A99' })).toEqual([]);
    expect(await idsOf(db, 'F1', { topic: 'A1', named: 'F1' })).toEqual(['F1']);
    expect(await idsOf(db, 'F5', { topic: 'A1', named: 'F5' })).toEqual([]);
    // A qualified key keeps naming one ferret's key only.
    expect((await idsOf(db, 'gnu', { topic: 'lead/A1' })).toSorted()).toEqual(['F1', 'F3']);
  });

  it('should keep what it read and say partial when the candidates are late, and answer partial when the state is', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'shared one' }));
    await indexedBy(db);
    for (const kind of ['timeout', 'busy'] as const) {
      const first = new RealTaskSearch(
        { page: (async () => err({ kind })) as never, mutate: portOf(db).mutate as never },
        optionsOf(),
      );
      expect(await first.find({ q: 'xx', state: 'all', limit: 5, deadline: deadlineIn(1_000) })).toEqual({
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
    await indexedBy(db);
    const flaky = (lateWhen: (sql: string) => boolean) =>
      new TaskSearch({
        page: async (sql, params) =>
          lateWhen(sql) ? err({ kind: 'timeout' }) : ok(db.query(sql).all(...((params ?? []) as never[])) as never),
      });
    const named = { q: 'shared', state: 'all', limit: 5, named: 'F1', deadline: deadlineIn(1_000) } as const;
    const windowLate = await flaky(sql => sql.includes('ORDER BY')).find(named);
    expect(windowLate.rows.map(row => row.id)).toEqual(['F1']);
    expect(windowLate.partial).toBe(true);
    const namedLate = await flaky(sql => sql.includes('AND rowid = (SELECT')).find(named);
    expect(namedLate.rows.map(row => row.id)).toEqual(['F1']);
    expect(namedLate.partial).toBe(true);
  });

  it('should answer partial at once, reading nothing, for a budget already spent or one below the least a read may be given', async () => {
    let reads = 0;
    const search = new TaskSearch({
      page: async () => {
        reads += 1;
        return ok([]);
      },
    });
    expect(await search.find({ q: 'xx', state: 'all', limit: 5, deadline: { remainingMs: () => 0 } })).toEqual({
      rows: [],
      more: false,
      partial: true,
    });
    expect(await search.find({ q: 'xx', state: 'all', limit: 5, deadline: { remainingMs: () => 5 } })).toEqual({
      rows: [],
      more: false,
      partial: true,
    });
    expect(reads).toBe(0);
  });

  it('should refuse with the board’s unavailable answer a read that failed for another reason', async () => {
    const search = new RealTaskSearch(
      { page: (async () => err({ kind: 'failed', message: 'disk' })) as never, mutate: portOf(open()).mutate as never },
      optionsOf(),
    );
    expect(await search.find(request('xx', { limit: 5 })).catch((error: unknown) => error)).toBeInstanceOf(
      BoardUnavailableError,
    );
  });

  it('should halve a candidate read that comes back too large, and leave out one task that alone is too large, saying partial', async () => {
    const db = open();
    for (const n of [1, 2, 3, 4, 5]) put(db, boardTask({ id: `F${n}`, title: 'shared' }));
    await indexedBy(db);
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
    await indexedBy(db);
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

/** A long text of distinct words, so its index cost follows its length (a repeated phrase hides what a long brief costs). */
const longText = (words: number, seed = 1): string =>
  Array.from({ length: words }, (_, k) => `w${((k * 7919 + seed) % 100003).toString(36)}`).join(' ');

describe('the job is bounded by WORK, not by the number of tasks', () => {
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
    const search = await indexedBy(db, { pause: async () => void seen.push(indexed(db)) });
    const steps = seen.map((count, at) => count - (seen[at - 1] ?? 0));
    expect(indexed(db)).toBe(60);
    expect(steps.length).toBeGreaterThan(10);
    // Each batch took at most INDEX_BATCH_BYTES of text (60,000 characters a task: two at the most plus one over), never 200 tasks.
    expect(Math.max(...steps)).toBeLessThanOrEqual(Math.max(1, Math.floor(INDEX_BATCH_BYTES / 60_000)) + 1);
    expect((await search.find(request('long', { limit: 1 }))).rows).toHaveLength(1);
  });
});

describe('what a hit shows is cut from the masked index', () => {
  const brief = `${longText(1_500)} sunflowerdiagram ${'x'.repeat(70_000)} ${longText(1_500, 7)} tailmarker`;

  it('should cut the excerpt of the tasks of a page around the words, whole whatever the length of the text, and leave out what it does not hold', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Plain', brief }));
    put(db, boardTask({ id: 'F2', title: 'Short one', brief: 'sunflowerdiagram in a short brief' }));
    const search = await indexedBy(db);
    const hits = await search.find(request('sunflowerdiagram'));
    expect(hits.partial).toBe(false);
    expect(hits.rows.map(row => row.id).toSorted()).toEqual(['F1', 'F2']);
    const excerpts = await search.excerpts(['F1', 'F2', 'F9'], 'sunflowerdiagram', deadlineIn(10_000));
    expect([...excerpts.keys()].toSorted()).toEqual(['F1', 'F2']);
    expect(excerpts.get('F2')?.fbody).toContain('sunflowerdiagram in a short brief');
    expect(excerpts.get('F1')?.fbody).toContain('sunflowerdiagram');
    expect((excerpts.get('F1')?.fbody ?? '').length).toBeLessThanOrEqual(300);
    // A word at the very end of a text the length of a book is found, and shown, like any other.
    const end = await search.excerpts(['F1'], 'tailmarker', deadlineIn(10_000));
    expect(end.get('F1')?.fbody).toContain('tailmarker');
  });

  it('should cut the excerpt around the match SQLite found: a control character before a far match cannot take the marker’s place, and SQLite’s own equivalences find it', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Maple', brief: `Before \u0001 ${'界'.repeat(2_000)}\nvisiblemapletail` }));
    put(db, boardTask({ id: 'F2', title: 'Sigma', brief: 'the word μέσος is here' }));
    const search = await indexedBy(db);
    const far = await search.excerpts(['F1'], 'visiblemapletail', deadlineIn(10_000));
    expect(far.get('F1')?.fbody).toContain('visiblemapletail');
    const greek = await search.excerpts(['F2'], 'μέσοσ', deadlineIn(10_000));
    expect(greek.get('F2')?.fbody).toContain('μέσος');
    // The column no word matched in has no excerpt: a non-empty one says which column the words were in.
    expect(greek.get('F2')?.fnotes).toBe('');
  });

  it('should carry SQLite column evidence for title and summary, including final sigma', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Quarterly plan', summary: 'The word μέσος is in this summary' }));
    put(db, boardTask({ id: 'F2', title: 'The word μέσος is in this title', summary: 'Quarterly summary' }));
    const search = await indexedBy(db);
    const cuts = await search.excerpts(['F1', 'F2'], 'μέσοσ', deadlineIn(10_000));
    expect(cuts.get('F1')).toMatchObject({
      ftitle: '',
      fsummary: 'The word μέσος is in this summary',
      fbody: '',
      fnotes: '',
    });
    expect(cuts.get('F2')).toMatchObject({
      ftitle: 'The word μέσος is in this title',
      fsummary: '',
      fbody: '',
      fnotes: '',
    });
  });

  it('should write no control character into the index: each is a space, so a word on either side of one is two words', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Controls', brief: 'left\u0001right and\u0000another' }));
    await indexedBy(db);
    const row = db.query('SELECT body FROM tasks_fts').get() as { body: string };
    expect(row.body).toContain('left right and another');
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the point of the test
    expect(row.body).not.toMatch(/[\u0000-\u0008\u000B-\u001F]/u);
    expect(held(db, 'left')).toBe(1);
  });

  it('should ask for nothing when there are no tasks or no words, and leave an excerpt out when its read is late or too large', async () => {
    const db = open();
    put(db, boardTask({ id: 'F1', title: 'Plain', brief: 'wordhere' }));
    await indexedBy(db);
    let reads = 0;
    const counting = new TaskSearch({
      page: async (sql, params) => {
        reads += 1;
        return ok(db.query(sql).all(...((params ?? []) as never[])) as never);
      },
    });
    expect((await counting.excerpts([], 'wordhere', deadlineIn(1_000))).size).toBe(0);
    expect((await counting.excerpts(['F1'], ' -- ', deadlineIn(1_000))).size).toBe(0);
    expect(reads).toBe(0);
    for (const kind of ['timeout', 'too-large'] as const) {
      const late = new TaskSearch({
        page: async () => err(kind === 'timeout' ? { kind } : { kind, bytes: 9, cap: 1 }),
      });
      expect((await late.excerpts(['F1'], 'wordhere', deadlineIn(1_000))).size).toBe(0);
    }
  });
});

describe('the plan', () => {
  const plans = (more: Partial<TaskSearchRequest>): string[] => {
    const db = open();
    const sql = taskSearchPlans({ q: 'x', state: 'all', limit: 5, deadline: deadlineIn(1_000), ...more }, '"x"*');
    const plan = (statement: string, params: readonly unknown[]): string =>
      (db.query(`EXPLAIN QUERY PLAN ${statement}`).all(...(params as never[])) as { detail: string }[])
        .map(row => row.detail)
        .join('\n');
    return [sql.page, ...(sql.named === undefined ? [] : [sql.named])].map(statement =>
      plan(statement.sql, statement.params),
    );
  };

  it('should name the full-text index and never scan the tasks table', () => {
    for (const more of [
      {},
      { state: 'open' as const },
      { state: 'closed' as const },
      { project: 'p' },
      { closedSince: '2026-01-01T00:00:00.000Z' },
      { closedSince: '2026-01-01T00:00:00.000Z', olderOnly: true },
      { named: 'F1' },
    ]) {
      for (const plan of plans(more)) {
        expect(plan).toContain('VIRTUAL TABLE INDEX');
        expect(plan).not.toMatch(/SCAN tasks\b(?!_)/u);
      }
    }
  });

  it('should seek a bare topic id on the ask-id index, and walk the tree by `tasks_parent`', () => {
    for (const plan of plans({ topic: 'A7' })) {
      expect(plan).toContain('VIRTUAL TABLE INDEX');
      expect(plan).toMatch(/SEARCH tasks USING INDEX tasks_topic_ask/u);
      expect(plan).not.toMatch(/SCAN (?:tasks|c)\b(?! USING)/u);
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

describe('the job reads a page of the dirty set in the order of an index, never by sorting the table', () => {
  const planOf = (db: Database, sql: string, params: readonly unknown[] = []): string[] =>
    (db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as never[])) as { detail: string }[]).map(row => row.detail);

  it('should not scan the dirty table or sort it: EXPLAIN names the two partial indexes, no SCAN without an index, no TEMP B-TREE', () => {
    const db = open();
    for (const [name, sql, params] of [
      ['dirtyPage', dirtyPage().sql, []],
      ['RESEED_PAGE', RESEED_PAGE, ['']],
    ] as const) {
      const plan = planOf(db, sql, params);
      expect(
        plan.filter(line => /TEMP B-TREE/u.test(line)),
        `${name}: ${plan.join(' | ')}`,
      ).toEqual([]);
      expect(
        plan.filter(line => /^SCAN (?!(?:p|n)$|\(subquery-\d+\)$)(?!.*USING)/u.test(line)),
        `${name}: ${plan.join(' | ')}`,
      ).toEqual([]);
    }
    const plan = planOf(db, dirtyPage().sql).join(' | ');
    expect(plan).toContain('USING INDEX tasks_fts_dirty_stale');
    expect(plan).toContain('USING INDEX tasks_fts_dirty_fresh');
  });

  it('should take one batch, the stale marks first and each group in id order, weighed after it is picked', () => {
    const db = open();
    for (let n = 1; n <= 450; n += 1)
      put(db, boardTask({ id: `F${String(n).padStart(4, '0')}`, title: `plain ${String(n)}` }));
    db.run('UPDATE tasks_fts_dirty SET stale = 1 WHERE CAST(substr(task_id, 2) AS INTEGER) % 3 = 0');
    const page = db.query(dirtyPage().sql).all() as { id: string; ver: number; weight: number }[];
    expect(page).toHaveLength(200);
    expect(page.slice(0, 150).map(row => row.id)).toEqual(
      Array.from({ length: 150 }, (_, n) => `F${String(3 * (n + 1)).padStart(4, '0')}`),
    );
    const fresh = page.slice(150).map(row => row.id);
    expect(fresh).toEqual([...fresh].sort());
    expect(fresh.every(id => Number(id.slice(1)) % 3 !== 0)).toBe(true);
    expect(page.every(row => row.weight > 0)).toBe(true);
    db.run('DELETE FROM tasks_fts_dirty');
    db.run("INSERT INTO tasks_fts_dirty (task_id, ver, stale) VALUES ('GONE', 1, 1)");
    expect(db.query(dirtyPage().sql).all()).toEqual([{ id: 'GONE', ver: 1, weight: 0 }]);
  });

  it('should mark a reseed in chunks of ids, the version last: the marks of a chunk are its range, archived tasks with an index row included', () => {
    const db = open();
    for (let n = 1; n <= 450; n += 1)
      put(db, boardTask({ id: `F${String(n).padStart(4, '0')}`, title: `plain ${String(n)}` }));
    db.run('DELETE FROM tasks_fts_dirty');
    const page = db.query(RESEED_PAGE).all('F0200') as { id: string }[];
    expect([page.length, page[0]?.id, page.at(-1)?.id]).toEqual([200, 'F0201', 'F0400']);
    // F0250 was indexed, then archived: it is no longer indexable, and its row is cleaned by the job like any other mark.
    db.run("INSERT INTO tasks_fts_ids (task_id) VALUES ('F0250')");
    db.run("UPDATE tasks SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = 'F0250'");
    db.run('DELETE FROM tasks_fts_dirty');
    for (const statement of reseedChunk('F0201', 'F0400')) db.run(statement.sql, statement.params as never);
    const marked = (
      db.query('SELECT task_id FROM tasks_fts_dirty ORDER BY task_id').all() as { task_id: string }[]
    ).map(row => row.task_id);
    expect(marked).toHaveLength(200);
    expect(marked).toContain('F0250');
    expect(marked[0]).toBe('F0201');
    expect(db.query('SELECT value FROM tasks_fts_state').all()).toEqual([]);
    db.run(versionStatement('v1').sql, versionStatement('v1').params as never);
    expect(db.query('SELECT value FROM tasks_fts_state').all()).toEqual([{ value: 'v1' }]);
  });
});

describe('a kick is never lost: a write that lands while a job runs or backs off is indexed with no caller', () => {
  /** The port, its state read failing `times` times (a worker timeout under load) and the job's page of marks held once, empty, until released. */
  const rig = (db: Database, times: number) => {
    let left = times;
    let release: (() => void) | undefined;
    let looking: (() => void) | undefined;
    const looked = new Promise<void>(resolve => (looking = resolve));
    let hold = false;
    const port = portOf(db);
    return {
      looked,
      hold: () => (hold = true),
      release: () => release?.(),
      port: {
        mutate: port.mutate,
        page: async (sql: string, params?: readonly unknown[]) => {
          if (left > 0 && sql.startsWith('SELECT value FROM tasks_fts_state')) {
            left -= 1;
            return err({ kind: 'timeout' } as never);
          }
          const rows = await port.page(sql, params);
          if (hold && sql === dirtyPage().sql) {
            hold = false;
            looking?.();
            await new Promise<void>(resolve => (release = resolve));
            return ok([] as never);
          }
          return rows;
        },
      },
    };
  };

  it('should index a write that lands inside the back-off once its pause is over, answering partial, never a definitive miss, until then', async () => {
    const db = open();
    const timers = new Timers();
    const said: string[] = [];
    const flaky = rig(db, 0);
    const search = new RealTaskSearch(flaky.port as never, optionsOf({ timers, warn: m => void said.push(m) }));
    put(db, boardTask({ id: 'F1', title: 'Marigold plan' }));
    search.kick();
    await search.settled();
    const failing = rig(db, 1);
    const backing = new RealTaskSearch(failing.port as never, optionsOf({ timers, warn: m => void said.push(m) }));
    put(db, boardTask({ id: 'F2', title: 'Wombat plan' }));
    backing.kick();
    await backing.settled();
    expect(said).toEqual([
      'the task search index could not be kept current: the task search index could not be read: timeout',
    ]);
    put(db, boardTask({ id: 'F3', title: 'Quokka plan' }));
    backing.kick();
    await backing.settled();
    expect(indexed(db)).toBe(1);
    const during = await backing.find(request('quokka'));
    expect(during).toEqual({ rows: [], more: false, partial: true });
    await timers.fire();
    await backing.settled();
    const after = await backing.find(request('quokka'));
    expect(after.rows.map(row => row.id)).toEqual(['F3']);
    expect(after.partial).toBe(false);
    expect((await backing.find(request('wombat'))).rows.map(row => row.id)).toEqual(['F2']);
    await backing.close();
  });

  it('should not lose a kick that arrives while the job runs: the job that ends starts again for it', async () => {
    const db = open();
    const timers = new Timers();
    const held = rig(db, 0);
    const search = new RealTaskSearch(held.port as never, optionsOf({ timers }));
    put(db, boardTask({ id: 'F1', title: 'Gerenuk old' }));
    search.kick();
    await search.settled();
    held.hold();
    put(db, boardTask({ id: 'F2', title: 'Gerenuk first' }));
    search.kick();
    await held.looked;
    // The job's look at the marks is over and empty: this write is not in it, and its kick arrives while the job still runs.
    put(db, boardTask({ id: 'F3', title: 'Gerenuk second' }));
    search.kick();
    held.release();
    await search.settled();
    expect((await search.find(request('gerenuk'))).rows.map(row => row.id).sort()).toEqual(['F1', 'F2', 'F3']);
    await search.close();
  });

  it('should cancel the retry on close and start nothing after it', async () => {
    const db = open();
    const timers = new Timers();
    const failing = rig(db, 1);
    const search = new RealTaskSearch(failing.port as never, optionsOf({ timers, warn: () => undefined }));
    put(db, boardTask({ id: 'F1', title: 'Marigold plan' }));
    search.kick();
    await search.settled();
    expect(timers.live).toBe(1);
    await search.close();
    expect(timers.live).toBe(0);
    await timers.fire();
    await search.settled();
    search.kick();
    await search.settled();
    await search.close();
    expect(indexed(db)).toBe(0);
  });
});
