/**
 * THE BOARD'S DATABASE THREAD GOES SILENT, on the real thread and the real file: a write whose answer never came is sent again until the thread is
 * well, is made once, and is told as made. The clock is the rows' own and waits for the thread (`thread-time.ts`): the 10 s until a silent thread is
 * replaced take no time, and a computer that is slow takes none of them away.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StateFileDef, WorkerHandle, WorkersPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { bunWorkers, state, workersFor } from '@ferretry/kernel/host';
import type { DbFailure, Mutation } from '@ferretry/kernel/worker-db';
import { BoardDbFile } from '../../../contract/board-db.ts';
import type { TaskId } from '../../../contract/index.ts';
import { BOARD_UNSURE_MESSAGE } from '../../../contract/unsure.ts';
import { type LazyBoardDb, lazyBoardDb, SILENT_WRITE_MS } from '../../../daemon/adapters/store/lazy-db.ts';
import { refusalOf, SqliteTaskStore, writeRefusalOf } from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { BOARD_UNAVAILABLE_MESSAGE } from '../../../daemon/lib/board/errors.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';
import { boardTask, MACHINE } from '../../support/board.ts';
import { type ThreadTime, threadTime } from '../../support/thread-time.ts';

/**
 * `before`: the thread never hears the next write, nor anything after it. `after`: it makes the next write and its answer is lost, as is every later
 * one. `read`: as `before`, from the next read on. `for good`: every thread that is opened from now on is deaf to all but its opening.
 */
type Silence = 'before' | 'after' | 'read' | 'for good';

const open: LazyBoardDb[] = [];
const homes: string[] = [];
const times: ThreadTime[] = [];
afterEach(async () => {
  for (const db of open.splice(0)) await db.close();
  for (const time of times.splice(0)) time.end();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

/** The same threads on a slow computer: whatever they say is heard this much later. */
const slowed = (ms: number, workers: WorkersPort): WorkersPort =>
  ms === 0
    ? workers
    : {
        ...workers,
        start: (url, options) => {
          const handle = workers.start(url, options);
          // One wait for all who listen, so they still hear it in one go and in their order.
          const listeners = new Set<(message: unknown) => void>();
          handle.onMessage(message => {
            setTimeout(() => {
              for (const listener of listeners) listener(message);
            }, ms);
          });
          return {
            ...handle,
            onMessage: listener => {
              listeners.add(listener);
              return () => void listeners.delete(listener);
            },
          };
        },
      };

/** `slowMs`: how long the computer (not the thread) keeps every message of the thread, in real time. */
const rig = (slowMs = 0) => {
  const home = mkdtempSync(join(tmpdir(), 'fy-silent-'));
  homes.push(home);
  const port = state.createStatePort({
    home,
    pluginId: 'board',
    fs: state.createMemoryHostFs(),
    files: [BoardDbFile] as unknown as StateFileDef[],
  });
  const time = threadTime();
  times.push(time);
  const { clock } = time;
  const real = time.over(
    slowed(
      slowMs,
      workersFor(bunWorkers(), () => (def, name) => port.sqliteGrant(def, name)),
    ),
  );
  let next: Silence | undefined;
  /** Until when (on the rows' clock) the thread stands still: what it is sent meanwhile is heard after that, in the order it came. */
  let frozenUntil = 0;
  let held: Promise<void> = Promise.resolve();
  const workers: WorkersPort = {
    ...real,
    start: (url, options): WorkerHandle => {
      const handle = real.start(url, options);
      let deaf = false;
      let mute = false;
      return {
        ...handle,
        post: message => {
          const { op } = message as { op?: string };
          if (op === 'close') return handle.post(message);
          if (next === 'for good') deaf = true;
          else if (next === 'read' ? op === 'read' : next !== undefined && op === 'mutate') {
            if (next === 'after') mute = true;
            else deaf = true;
            next = undefined;
          }
          if (deaf) return;
          if (frozenUntil <= clock.nowMs()) return handle.post(message);
          held = held
            .then(async () => await clock.sleep(milliseconds(Math.max(0, frozenUntil - clock.nowMs()))))
            .then(() => handle.post(message));
        },
        onMessage: listener =>
          handle.onMessage(message => {
            if (!mute || (message as { kind?: string }).kind !== 'answer') listener(message);
          }),
      };
    },
  };
  const over = (through: WorkersPort) => {
    const db = lazyBoardDb({ workers: through, clock });
    open.push(db);
    const store = new SqliteTaskStore({
      db,
      serial: new KeyedSerial(),
      diagnostics: { warn: () => undefined },
      machineId: () => MACHINE,
      now: () => new Date().toISOString(),
    });
    return { db, store };
  };
  const { db, store } = over(workers);
  const mark = (name: string, over: Partial<Mutation> = {}): Mutation => ({
    request: { caller: 'ferret:f1', requestId: name, digest: name, result: '"made"' },
    statements: [{ sql: 'INSERT INTO retention_marks (name, value) VALUES (?, ?)', params: [name, 'x'] }],
    ...over,
  });
  const marks = async (): Promise<readonly string[]> => {
    const rows = await db.read<{ name: string }>('SELECT name FROM retention_marks ORDER BY name LIMIT 50', []);
    if (!rows.ok) throw new Error(rows.error.kind);
    return rows.value.map(row => row.name);
  };
  const timed = async <T>(work: () => Promise<T>): Promise<{ readonly got: T; readonly ms: number }> => {
    const began = clock.nowMs();
    const got = await work();
    return { got, ms: clock.nowMs() - began };
  };
  const silence = (kind: Silence): void => {
    next = kind;
  };
  /** The thread stands still for this long from now (the disk under it is frozen), and then answers everything it was sent. */
  const freeze = (ms: number): void => {
    frozenUntil = clock.nowMs() + ms;
  };
  /** A thread of its own on the same file: what the one that was stuck still makes, late. */
  const late = () => over(real);
  /** Lets this much time pass on the rows' clock. */
  const wait = async (ms: number): Promise<void> => await clock.sleep(milliseconds(ms));
  return { db, store, mark, marks, timed, silence, freeze, wait, late };
};
const create = async (store: SqliteTaskStore): Promise<string> =>
  await store
    .create('feature', async id => ({ task: boardTask({ id }), result: null }))
    .then(
      made => made.id,
      (error: Error) => error.message,
    );

test('a slow computer takes no time from the rows: the thread is waited for, and the clock stands meanwhile', async () => {
  const world = rig(400);
  const wrote = await world.timed(async () => await world.db.mutate(world.mark('one')));
  expect(wrote.got.ok && wrote.got.value.replayed).toBe(false);
  expect(wrote.ms).toBe(0);
});

describe('a write whose answer never came', () => {
  for (const silence of ['before', 'after'] as const)
    test(`the thread goes silent ${silence} the write: it is made once, and told as made`, async () => {
      const world = rig();
      expect(await world.marks()).toEqual([]);
      world.silence(silence);
      const wrote = await world.db.mutate(world.mark('one'));
      expect(wrote.ok && wrote.value).toMatchObject({ replayed: false, result: '"made"' });
      expect(await world.marks()).toEqual(['one']);
    });

  test('what a first try finds there is somebody else’s, and is told as found', async () => {
    const world = rig();
    await world.db.mutate(world.mark('one'));
    const again = await world.db.mutate(world.mark('one'));
    expect(again.ok && again.value.replayed).toBe(true);
  });

  test('what a later try finds there is its own only by its own result: another write with the same id is told as found', async () => {
    const world = rig();
    await world.marks();
    world.silence('before');
    const mine = world.db.mutate(world.mark('one'));
    const theirs = world.mark('one');
    await world.late().db.mutate({ ...theirs, request: { ...theirs.request, result: '"another"' } });
    const wrote = await mine;
    expect(wrote.ok && wrote.value).toMatchObject({ replayed: true, result: '"another"' });
  });

  test('a refusal that comes at a later try stays that refusal: nothing was made', async () => {
    const world = rig();
    await world.marks();
    world.silence('before');
    const statements = [{ sql: "UPDATE retention_marks SET value = 'y' WHERE name = 'none'", expectChanges: 1 }];
    const wrote = await world.db.mutate(world.mark('one', { statements }));
    expect(!wrote.ok && wrote.error.kind).toBe('stale');
  });

  test('five at once share one wait: a thread that never gets well holds them for 15 s in all, and a later one for its own try', async () => {
    const world = rig();
    await world.marks();
    world.silence('for good');
    const five = await world.timed(
      async () => await Promise.all([1, 2, 3, 4, 5].map(async n => await world.db.mutate(world.mark(String(n))))),
    );
    expect(five.got.map(each => !each.ok && each.error.kind)).toEqual(Array.from({ length: 5 }, () => 'timeout'));
    expect(five.ms).toBeGreaterThan(SILENT_WRITE_MS - 3_000);
    expect(five.ms).toBeLessThan(SILENT_WRITE_MS + 3_000);
    const late = await world.timed(async () => await world.db.mutate(world.mark('late')));
    expect(!late.got.ok && late.got.error.kind).toBe('timeout');
    expect(late.ms).toBeLessThan(6_000);
  });
});

describe('a thread that stands still for a while and then answers', () => {
  test('the reads that stand before a save wait for it as the write does: nothing is refused for a stand-still of 7 s', async () => {
    const world = rig();
    await create(world.store);
    world.freeze(7_000);
    const read = await world.timed(async () => await world.store.get('F1' as TaskId));
    expect(read.got?.id).toBe('F1');
    expect(read.ms).toBeGreaterThan(5_000);
    expect(read.ms).toBeLessThan(SILENT_WRITE_MS);
  });

  test('a save that begins with a read is made once the thread is back, and is told as made', async () => {
    const world = rig();
    await create(world.store);
    world.freeze(7_000);
    const written = await world.store
      .write('F1' as TaskId, async task => ({ task: { ...(task ?? boardTask()), title: 'Kept' }, result: 'saved' }))
      .catch((error: Error) => error.message);
    expect(written).toBe('saved');
    expect((await world.store.get('F1' as TaskId))?.title).toBe('Kept');
  });

  test('a stand-still longer than the wait still ends: the read says the board cannot be reached, after 15 s and not before', async () => {
    const world = rig();
    await create(world.store);
    world.freeze(40_000);
    const read = await world.timed(
      async () => await world.store.get('F1' as TaskId).catch((error: Error) => error.message),
    );
    expect(read.got).toBe(BOARD_UNAVAILABLE_MESSAGE);
    expect(read.ms).toBeGreaterThan(SILENT_WRITE_MS - 3_000);
    expect(read.ms).toBeLessThan(SILENT_WRITE_MS + 3_000);
  });
});

describe('a save while many reads wait, and after a long quiet', () => {
  test('forty reads that wait for a thread that stands still 7 s do not fill its places: the save that comes meanwhile is made', async () => {
    const world = rig();
    await world.marks();
    world.freeze(7_000);
    const reads = Array.from(
      { length: 40 },
      async () => await world.db.read('SELECT name FROM retention_marks LIMIT 5', []),
    );
    await world.wait(4_200);
    const saved = await world.timed(async () => await world.db.mutate(world.mark('meanwhile')));
    expect(saved.got.ok).toBe(true);
    // Made in the very moment the thread is back: it had a place. One that found the queue full would come only at its next rest, 200 ms later (so the
    // save is asked off the beat of those rests).
    expect(saved.ms).toBe(7_000 - 4_200);
    expect((await Promise.all(reads)).every(each => each.ok)).toBe(true);
    expect(await world.marks()).toEqual(['meanwhile']);
  });

  test('a read that ran out for good, then a long quiet, then a thread that stands still 7 s: the save is made, the old silence is not counted', async () => {
    const world = rig();
    await world.marks();
    world.freeze(20_000);
    const gone = await world.db.read('SELECT name FROM retention_marks LIMIT 5', []);
    expect(!gone.ok && gone.error.kind).toBe('timeout');
    await world.wait(60_000);
    world.freeze(7_000);
    const saved = await world.db.mutate(world.mark('after-a-while'));
    expect(saved.ok).toBe(true);
  });
});

describe('a thread that stops hearing reads', () => {
  test('it is replaced while the read waits, and the read is answered by the new one', async () => {
    const world = rig();
    await create(world.store);
    world.silence('read');
    expect(await create(world.store)).toBe('F2');
  });
});

describe('what a person reads of it', () => {
  test('a write that was refused keeps its own sentence: only the one without an answer is not sure', () => {
    const refusals: readonly DbFailure[] = [
      { kind: 'busy' },
      { kind: 'caller-full', caller: 'ferret:f1', rows: 1, bytes: 1 },
      { kind: 'upgrading' },
      { kind: 'failed', message: 'database is locked' },
      { kind: 'stale', statement: 0, expected: 1, changes: 0 },
    ];
    for (const refusal of refusals) {
      expect(writeRefusalOf(refusal).message).toBe(refusalOf(refusal).message);
      expect(writeRefusalOf(refusal).message).not.toBe(BOARD_UNSURE_MESSAGE);
    }
    expect(writeRefusalOf({ kind: 'timeout' }).message).toBe(BOARD_UNSURE_MESSAGE);
    expect(refusalOf({ kind: 'timeout' }).message).toBe(BOARD_UNAVAILABLE_MESSAGE);
  });

  test('a new task whose answer is lost stands there once, and is told as made', async () => {
    const world = rig();
    expect(await create(world.store)).toBe('F1');
    world.silence('after');
    expect(await create(world.store)).toBe('F2');
    expect((await world.store.many(['F1', 'F2', 'F3'] as TaskId[])).map(task => task.id)).toEqual(['F1', 'F2']);
  });

  test('a task that a stuck thread changed late is not told as saved to who wrote it meanwhile: read again, and write again', async () => {
    const world = rig();
    await create(world.store);
    const write = async (store: SqliteTaskStore, title: string): Promise<string> =>
      await store
        .write('F1' as TaskId, async task => ({ task: { ...(task ?? boardTask()), title }, result: 'saved' }))
        .catch((error: Error) => error.message);
    const { store } = world.late();
    world.silence('before');
    const mine = write(world.store, 'Mine');
    expect(await write(store, 'Made late')).toBe('saved');
    expect(await mine).toContain('nothing was written');
    expect((await world.store.get('F1' as TaskId))?.title).toBe('Made late');
    expect(await write(world.store, 'Mine')).toBe('saved');
    expect((await world.store.get('F1' as TaskId))?.title).toBe('Mine');
  });

  test('only a write that ran out is not sure; a read before it that ran out says that the board cannot be reached', async () => {
    const world = rig();
    await create(world.store);
    // For good: a read now waits as long as a write, so a thread that is replaced meanwhile (see the row above) is heard; here every one is deaf.
    world.silence('for good');
    expect(await create(world.store)).toBe(BOARD_UNAVAILABLE_MESSAGE);
    const unsure = rig();
    await unsure.marks();
    const answer = unsure.db.mutate;
    const store = new SqliteTaskStore({
      db: {
        ...unsure.db,
        mutate: async (mutation, options) => {
          unsure.silence('for good');
          return await answer(mutation, options);
        },
      },
      serial: new KeyedSerial(),
      diagnostics: { warn: () => undefined },
      machineId: () => MACHINE,
      now: () => new Date().toISOString(),
    });
    expect(await create(store)).toBe(BOARD_UNSURE_MESSAGE);
  });
});
