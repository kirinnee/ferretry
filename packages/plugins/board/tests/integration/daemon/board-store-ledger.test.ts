/**
 * The 100% integration ledger of the board's store adapters (`card-rows.ts`, `lazy-db.ts`, `sqlite-task-store.ts`):
 * the paths that only a worker that answers "too large" or a damaged row reaches. The real store runs over the real
 * worker, behind a thin database that refuses what a rule names, exactly as the worker's own size cap would.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StoreDamagedError, installSchema, openWorkerDb, schemaHash } from '@ferretry/kernel/worker-db';
import { bunWorkers, systemClock } from '@ferretry/kernel/host';
import type { Clock, WorkersPort, SqliteHandle } from '@ferretry/kernel/contract';
import type { DbFailure } from '@ferretry/kernel/worker-db';
import { type Task, type TaskId } from '../../../contract/index.ts';
import { clipBytes, cardRow, cardParams, eventParams } from '../../../daemon/adapters/store/card-rows.ts';
import { INSERT_TASK_SQL, INSERT_EVENT_SQL } from '../../../daemon/adapters/store/board-db-sql.ts';
import { BOARD_DB_SCHEMA } from '../../../daemon/adapters/store/board-db-schema.ts';
import { BoardDbFile } from '../../../contract/board-db.ts';
import { type BoardDb, lazyBoardDb } from '../../../daemon/adapters/store/lazy-db.ts';
import { SqliteTaskStore, refusalOf } from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { BoardError, BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';
import { boardTask, ferretActor, MACHINE } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const open = async (): Promise<BoardDbRig> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  return rig;
};

const TOO_LARGE: DbFailure = { kind: 'too-large', bytes: 2_000_000, cap: 1_000_000 };
type Refuse = (kind: 'read' | 'page', sql: string, params: readonly unknown[]) => DbFailure | undefined;

/** A store over the rig's own file whose reads and pages are refused where `refuse` says so. */
const storeRefusing = (rig: BoardDbRig, refuse: Refuse): SqliteTaskStore => {
  const db: BoardDb = {
    ...rig.db,
    read: async (sql, params, options) => {
      const refused = refuse('read', sql, params ?? []);
      return refused === undefined ? await rig.db.read(sql, params, options) : { ok: false, error: refused };
    },
    page: async (sql, params, options) => {
      const refused = refuse('page', sql, params ?? []);
      return refused === undefined ? await rig.db.page(sql, params, options) : { ok: false, error: refused };
    },
  };
  return new SqliteTaskStore({
    db,
    serial: new KeyedSerial(),
    diagnostics: { warn: () => undefined },
    machineId: () => MACHINE,
    now: () => new Date().toISOString(),
  });
};

const limitOf = (sql: string): number => Number(/LIMIT (\d+)$/.exec(sql)?.[1] ?? 0);
const put = async (rig: BoardDbRig, task: Task): Promise<void> => {
  await rig.store.write(task.id, async () => ({ task, result: null }));
};
let breaks = 0;
const breakRow = async (rig: BoardDbRig, sql: string, params: unknown[] = []): Promise<void> => {
  const done = await rig.db.mutate({
    request: { caller: 'test', requestId: `break-${++breaks}`, digest: 'd', result: 'null' },
    statements: [{ sql, params, expectChanges: 1 }],
  });
  expect(done.ok).toBe(true);
};
/** The sentence a refused call carries (a bare `rejects` also passes on a 2 s worker timeout, so the text is checked). */
const refusal = async (call: Promise<unknown>): Promise<string> => {
  const error = await call.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(BoardUnavailableError);
  return (error as BoardUnavailableError).detail;
};
const child = (id: string, parent: string): Task =>
  boardTask({ id, parent: { machineId: MACHINE, id: parent as TaskId } as never });

describe('the board store, over a worker that says "too large"', () => {
  test('a whole-board scan halves its page, and one that fails otherwise refuses', async () => {
    const rig = await open();
    for (let n = 1; n <= 6; n += 1) await put(rig, boardTask({ id: `F${n}` }));
    const store = storeRefusing(rig, (kind, sql) =>
      kind === 'read' && sql.includes('INDEXED BY') && limitOf(sql) > 3 ? TOO_LARGE : undefined,
    );
    expect((await store.read()).cards.map(card => card.id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6']);

    const broken = storeRefusing(rig, kind =>
      kind === 'read' ? { kind: 'failed', message: 'the worker went away' } : undefined,
    );
    expect(await refusal(broken.read())).toBe('the worker went away');
  });

  test('cards by id are split when a read is too large, with their links and their histories', async () => {
    const rig = await open();
    for (let n = 1; n <= 4; n += 1) await put(rig, boardTask({ id: `F${n}` }));
    const ids = ['F1', 'F2', 'F3', 'F4'] as TaskId[];
    const store = storeRefusing(rig, (kind, sql, params) => {
      if (kind === 'read' && sql.includes('WHERE id IN') && params.length > 1) return TOO_LARGE;
      if (kind === 'read' && sql.includes('FROM card_links') && params.length > 1) return TOO_LARGE;
      if (kind === 'page' && params.length > 2) return TOO_LARGE;
      return undefined;
    });
    expect((await store.many(ids)).map(card => card.id).sort()).toEqual(ids);
  });

  test('a card whose window is too large is read with a smaller one, down to none', async () => {
    const rig = await open();
    await put(rig, boardTask());
    // Too large while a structural window is asked for: the tail alone (structural 0) answers.
    const noStructural = storeRefusing(rig, (kind, sql) =>
      kind === 'page' && sql.includes('bulk = 0') ? TOO_LARGE : undefined,
    );
    expect((await noStructural.get('F1' as TaskId, { tail: 200 }))?.id).toBe('F1');
    // A caller that wants no tail gets the structural events alone.
    expect((await rig.store.get('F1' as TaskId, { tail: 0 }))?.id).toBe('F1');
    // Too large at every size: the card is unreadable for this read, and its neighbourhood says it is quarantined.
    const never = storeRefusing(rig, kind => (kind === 'page' ? TOO_LARGE : undefined));
    const snapshot = await never.read();
    expect(snapshot.cards).toEqual([]);
    expect(snapshot.quarantined.map(each => each.id)).toEqual(['F1']);
  });

  test('the neighbourhood of a card that is no card says it is quarantined', async () => {
    const rig = await open();
    await put(rig, boardTask());
    await breakRow(rig, "UPDATE tasks SET body = '{}' WHERE id = 'F1'");
    const said = await rig.store.neighbourhood('F1' as TaskId).catch((error: unknown) => error);
    expect(said).toBeInstanceOf(BoardError);
    expect((said as Error).message).toContain('quarantined');
    expect(await rig.store.neighbourhood('F404' as TaskId)).toEqual([]);
    // Any other failure is not "quarantined": it is passed on as it is.
    const down = storeRefusing(rig, kind =>
      kind === 'read' ? { kind: 'failed', message: 'the worker went away' } : undefined,
    );
    expect(await refusal(down.neighbourhood('F1' as TaskId))).toBe('the worker went away');
  });

  test('a card’s children are found, and the page is halved when it is too large', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1' }));
    await put(rig, child('F2', 'F1'));
    const store = storeRefusing(rig, (kind, sql) =>
      kind === 'read' && sql.includes('WHERE parent IN') && limitOf(sql) > 2 ? TOO_LARGE : undefined,
    );
    expect((await store.childrenOf(['F1' as TaskId])).map(card => card.id)).toEqual(['F2']);
  });

  test('a card’s history is paged smaller when it is too large, and a row that is no event is refused', async () => {
    const rig = await open();
    await put(rig, boardTask());
    const store = storeRefusing(rig, (kind, sql) =>
      kind === 'page' && sql.includes('FROM card_events') && limitOf(sql) > 2 ? TOO_LARGE : undefined,
    );
    expect((await store.cardEvents('F1' as TaskId, { limit: 50 })).events).toHaveLength(1);
    await breakRow(rig, "UPDATE card_events SET data = '{ not json' WHERE card_id = 'F1'");
    expect(await refusal(rig.store.cardEvents('F1' as TaskId, { limit: 50 }))).toContain('does not parse');
  });
});

describe('a write the store refuses to make', () => {
  test('a create that stores another id, a write that stores another id and a write that rewrites history', async () => {
    const rig = await open();
    expect(
      await refusal(rig.store.create('feature', async () => ({ task: boardTask({ id: 'F99' }), result: null }))),
    ).toContain('tried to store F99');
    await put(rig, boardTask());
    expect(
      await refusal(rig.store.write('F1' as TaskId, async () => ({ task: boardTask({ id: 'F2' }), result: null }))),
    ).toContain('tried to store F2');
    const rewritten = boardTask({
      history: [
        { seq: 1, at: '2020-01-01T00:00:00.000Z', actor: ferretActor('other'), type: 'created', laneId: 'new' },
      ],
    });
    expect(await refusal(rig.store.write('F1' as TaskId, async () => ({ task: rewritten, result: null })))).toContain(
      'rewrote history',
    );
  });

  test('a card that is valid JSON but no card is quarantined with a short reason', async () => {
    const rig = await open();
    await put(rig, boardTask());
    await breakRow(rig, "UPDATE tasks SET body = '{}' WHERE id = 'F1'");
    const snapshot = await rig.store.read();
    expect(snapshot.quarantined.map(each => each.id)).toEqual(['F1']);
    expect(Buffer.byteLength(snapshot.quarantined[0]?.reason ?? '', 'utf8')).toBeLessThanOrEqual(240);
  });

  test('the text of an event is clipped on a character boundary', async () => {
    const rig = await open();
    // 1,000 three-byte and 500 four-byte characters (5,000 bytes, 2,000 units): past the 4,096-byte column, so the store clips it when it writes the event.
    const note = {
      seq: 2,
      at: '2026-12-09T00:00:00.000Z',
      actor: ferretActor('lead'),
      type: 'note',
      text: '€'.repeat(1000) + '😀'.repeat(500),
    } as const;
    const base = boardTask();
    await put(rig, base);
    await put(rig, { ...base, history: [...base.history, note] } as Task);
    const rows = await rig.db.read<{ n: number }>("SELECT count(*) AS n FROM card_events WHERE card_id = 'F1'", []);
    expect(rows.ok && rows.value[0]?.n).toBe(2);
    for (const text of ['a😀', 'ab😀😀', '😀😀😀'])
      for (let bytes = 1; bytes < 12; bytes += 1) {
        const clipped = clipBytes(text, bytes);
        expect(Buffer.byteLength(clipped, 'utf8')).toBeLessThanOrEqual(bytes);
        expect(text.startsWith(clipped)).toBe(true);
        expect(clipped).not.toMatch(/[\ud800-\udbff]$/);
      }
  });
});

describe('every refusal of the worker has its sentence', () => {
  test('refusalOf names each kind', () => {
    const damage = { sentence: 'the board file is damaged' } as never;
    const sentences: [DbFailure, string][] = [
      [{ kind: 'conflict', caller: 'c', requestId: 'r1' }, 'r1'],
      [{ kind: 'caller-full', caller: 'someone', rows: 1, bytes: 1 }, 'someone'],
      [{ kind: 'busy' }, 'busy'],
      [{ kind: 'timeout' }, 'did not answer'],
      [TOO_LARGE, '2000000'],
      [{ kind: 'damaged', damage }, 'damaged'],
      [{ kind: 'lease-lost', effectId: 'e1' }, 'e1'],
      [{ kind: 'upgrading', percent: 42 }, '42%'],
      [{ kind: 'failed', message: 'boom' }, 'boom'],
    ];
    for (const [failure, sentence] of sentences) {
      const refusal = refusalOf(failure);
      expect(refusal instanceof BoardUnavailableError ? refusal.detail : refusal.message).toContain(sentence);
    }
    expect(refusalOf({ kind: 'conflict', caller: 'c', requestId: 'r1' })).toBeInstanceOf(BoardError);
    expect(refusalOf({ kind: 'stale', statement: 0, expected: 1, changes: 0 })).toBeInstanceOf(Error);
  });
});

describe('the lazy database', () => {
  /** A workers port whose start fails with what the test names. */
  const failingWorkers = (error: unknown): WorkersPort =>
    ({
      start: () => {
        throw error;
      },
    }) as never;
  const clock = (nowMs: () => number): Pick<Clock, 'nowMs' | 'after' | 'sleep'> =>
    ({ nowMs, after: () => Promise.resolve(), sleep: () => Promise.resolve() }) as never;

  test('a failed open answers a typed failure to every call, for a few seconds, and is tried again after', async () => {
    let now = 1_000;
    let starts = 0;
    const workers = {
      start: () => {
        starts += 1;
        throw new Error('no worker');
      },
    } as never as WorkersPort;
    const lazy = lazyBoardDb({ workers, clock: clock(() => now) });
    const answers = [
      await lazy.read('SELECT 1', []),
      await lazy.page('SELECT 1', []),
      await lazy.claim(1, 1),
      await lazy.complete('e', 1),
      await lazy.release('e', 1, 0),
      await lazy.changesSince(0, 1),
      await lazy.mutate({ request: { caller: 'c', requestId: 'r', digest: 'd', result: 'null' }, statements: [] }),
    ];
    for (const answer of answers) expect(answer.ok).toBe(false);
    expect(starts).toBe(1);
    now += 10_000;
    await lazy.read('SELECT 1', []);
    expect(starts).toBe(2);
    await lazy.close();
  });

  test('a damaged file is a damaged failure, and a worker never started has nothing to close', async () => {
    const damage = { sentence: 'damaged on disk' } as never;
    const lazy = lazyBoardDb({
      workers: failingWorkers(new StoreDamagedError(damage)),
      clock: clock(() => 1),
    });
    const answer = await lazy.read('SELECT 1', []);
    expect(!answer.ok && answer.error.kind).toBe('damaged');
    await lazy.close();
    const idle = lazyBoardDb({ workers: failingWorkers('x'), clock: clock(() => 1) });
    await idle.close();
  });
});
// The 41-statement schema and hash are eeb5088d52's own store record.
test('a filled base Board store gains only the money tail and keeps every saved row', async () => {
  const home = await mkdtemp(join(tmpdir(), 'fy-money-old-board-'));
  const file = join(home, 'board.sqlite');
  const old = new Database(file);
  const handle: SqliteHandle = {
    query: (sql, params = []) => old.query(sql).all(...(params as never[])) as never,
    run: (sql, params = []) => ({ changes: old.run(sql, params as never[]).changes }),
    transaction: work => old.transaction(work)(),
    close: () => old.close(),
  };
  const base = BOARD_DB_SCHEMA.slice(0, 41);
  expect(schemaHash(base)).toBe('dcbc3b33036ed0ec01056e350ce843ab91948d0f4321264bca782a3071ed68ca');
  installSchema(handle, base, 'board.sqlite');
  old.run('PRAGMA user_version = 1');
  const task = boardTask({ id: 'F12', title: 'Invented old task' });
  old.run(INSERT_TASK_SQL, cardParams(cardRow(task, () => true)) as never[]);
  for (const event of task.history) old.run(INSERT_EVENT_SQL, eventParams(task.id, event) as never[]);
  old.run("INSERT INTO card_links (card_id, kind, ref) VALUES ('F12', 'doc', 'invented-note')");
  old.run("INSERT INTO counters (prefix, next) VALUES ('F', 13)");
  old.run("INSERT INTO work_specs (task_id, version, markdown) VALUES ('F12', 1, 'Invented old spec')");
  old.run(
    "INSERT INTO work_spec_versions (task_id, version, markdown, at) VALUES ('F12', 1, 'Invented old spec', '2026-12-01T12:00:00Z')",
  );
  const tables = ['tasks', 'card_events', 'card_links', 'counters', 'work_specs', 'work_spec_versions'];
  const before = tables.map(table => ({ table, rows: old.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all() }));
  old.close();
  const real = bunWorkers();
  const workers: WorkersPort = {
    start: (url, options) =>
      real.start(url, {
        ...options,
        workerData: { ferretryState: [{ file: BoardDbFile, path: file, label: 'board.sqlite' }] },
      } as never),
  };
  const db = await openWorkerDb({
    workers,
    url: new URL('../../../daemon/adapters/store/board-db.worker.ts', import.meta.url),
    def: BoardDbFile,
    clock: systemClock(),
  });
  try {
    let ready = await db.read('SELECT 1');
    const until = Date.now() + 10_000;
    while (!ready.ok && ready.error.kind === 'upgrading' && Date.now() < until) {
      await Bun.sleep(10);
      ready = await db.read('SELECT 1');
    }
    if (!ready.ok) throw new Error(ready.error.kind);
    for (const entry of before) {
      const rows = await db.read(`SELECT * FROM ${entry.table} ORDER BY 1, 2`);
      expect(rows).toEqual({ ok: true, value: entry.rows });
    }
    expect(await db.read('SELECT * FROM work_money_approvals')).toEqual({ ok: true, value: [] });
    const stored = await db.read<{ body: string }>("SELECT body FROM tasks WHERE id = 'F12'");
    if (!stored.ok) throw new Error(stored.error.kind);
    expect(stored.value[0]?.body).toBe((before[0]?.rows[0] as { body?: string })?.body);
  } finally {
    await db.close();
    await rm(home, { recursive: true, force: true });
  }
});
