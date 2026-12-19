/**
 * CORE-80: `close()` resolves once the file is released. The close protocol against a fake worker (no thread, a manual
 * clock): the worker is asked to close its database, then terminated, and `close()` waits for the thread's real exit;
 * every wait is bounded, and a second close shares the first one's teardown. Plus the open rule that a file held by
 * another connection is "busy", never "damaged".
 */
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  defineState,
  type Cancel,
  type Clock,
  type WorkerExit,
  type WorkerHandle,
  type WorkersPort,
} from '../../contract/index.ts';
import { StoreDamagedError } from '../../host/state/errors.ts';
import { nodeSqliteFiles, openSqlite } from '../../host/state/sqlite-store.ts';
import { openWorkerDb } from '../../worker-db/index.ts';
import type { WireReply } from '../../worker-db/protocol.ts';

const Store = defineState({ name: 'wdc', path: 'wdc.sqlite', store: 'sqlite', format: 1 });

/** Timers fire only when the test advances time, so a bound is proved by advancing exactly past it. */
function manualClock(): Pick<Clock, 'nowMs' | 'after' | 'sleep'> & { advance(ms: number): void } {
  let now = 0;
  const timers = new Set<{ at: number; fn: () => void }>();
  return {
    nowMs: () => now,
    after: (delay, fn): Cancel => {
      const timer = { at: now + Number(delay), fn };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
    sleep: delay => new Promise(resolve => void timers.add({ at: now + Number(delay), fn: resolve })),
    advance(ms) {
      now += ms;
      for (const timer of [...timers])
        if (timer.at <= now) {
          timers.delete(timer);
          timer.fn();
        }
    },
  };
}

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn++) await new Promise<void>(resolve => setImmediate(resolve));
};

interface Behaviour {
  /** What the worker does with the close request. */
  onClose: 'answer' | 'silent' | 'die';
  /** What happens after `terminate()`: the thread ends at once, only when the test says, or never. */
  onTerminate: 'exit' | 'hold' | 'never';
  /** The first `ready` it posts. */
  ready?: WireReply;
}

function fake(behaviour: Behaviour) {
  const log: string[] = [];
  const messageListeners = new Set<(message: unknown) => void>();
  const exitListeners = new Set<(exit: WorkerExit) => void>();
  let exited = false;
  const end = (): void => {
    if (exited) return;
    exited = true;
    log.push('exit');
    for (const listener of [...exitListeners]) listener({ code: 0 });
  };
  const handle: WorkerHandle = {
    post: message => {
      if ((message as { op?: unknown }).op !== 'close') return;
      log.push('close asked');
      if (behaviour.onClose === 'answer') for (const l of [...messageListeners]) l({ kind: 'closed' });
      if (behaviour.onClose === 'die') end();
    },
    onMessage: listener => {
      messageListeners.add(listener);
      return () => void messageListeners.delete(listener);
    },
    onExit: listener => {
      exitListeners.add(listener);
      return () => void exitListeners.delete(listener);
    },
    terminate: async () => {
      log.push('terminate');
      if (behaviour.onTerminate === 'exit') queueMicrotask(end);
    },
  };
  const workers: WorkersPort = {
    start: () => {
      log.push('start');
      queueMicrotask(() => {
        for (const listener of [...messageListeners]) listener(behaviour.ready ?? { kind: 'ready' });
      });
      return handle;
    },
  };
  return { workers, log, end };
}

async function opened(behaviour: Behaviour, deadlineMs = 2_000) {
  const clock = manualClock();
  const worker = fake(behaviour);
  const db = await openWorkerDb({
    workers: worker.workers,
    url: new URL('file:///fake.worker.ts'),
    def: Store,
    clock,
    deadlineMs,
  });
  return { db, clock, ...worker };
}

describe('close(): asks the worker, terminates it, resolves once the thread has really ended', () => {
  test('answered `closed`, then terminated: close resolves only after the exit', async () => {
    const { db, log } = await opened({ onClose: 'answer', onTerminate: 'hold' });
    let done = false;
    void db.close().then(() => (done = true));
    await flush();
    expect(log).toEqual(['start', 'close asked', 'terminate']);
    expect(done).toBe(false); // terminate() has answered; the thread has not ended
    expect(db.health().state).toBe('closed');
  });

  test('the exit event releases it', async () => {
    const { db, log, end } = await opened({ onClose: 'answer', onTerminate: 'hold' });
    let done = false;
    void db.close().then(() => (done = true));
    await flush();
    end();
    await flush();
    expect(done).toBe(true);
    expect(log).toEqual(['start', 'close asked', 'terminate', 'exit']);
  });

  test('a worker that never answers closed: the ask is bounded by the call deadline, then it is terminated', async () => {
    const { db, clock, log } = await opened({ onClose: 'silent', onTerminate: 'exit' }, 100);
    let done = false;
    void db.close().then(() => (done = true));
    await flush();
    expect(log).toEqual(['start', 'close asked']);
    clock.advance(99);
    await flush();
    expect(log).toEqual(['start', 'close asked']);
    clock.advance(1);
    await flush();
    expect(log).toEqual(['start', 'close asked', 'terminate', 'exit']);
    expect(done).toBe(true);
  });

  test('a thread that never ends after terminate: the wait is bounded (2 s) and close still resolves', async () => {
    const { db, clock, log } = await opened({ onClose: 'answer', onTerminate: 'never' });
    let done = false;
    void db.close().then(() => (done = true));
    await flush();
    clock.advance(1_999);
    await flush();
    expect(done).toBe(false);
    clock.advance(1);
    await flush();
    expect(done).toBe(true);
    expect(log).toEqual(['start', 'close asked', 'terminate']);
  });

  test('a worker that ends while asked is not terminated again', async () => {
    const { db, log } = await opened({ onClose: 'die', onTerminate: 'never' });
    await db.close();
    expect(log).toEqual(['start', 'close asked', 'exit']);
  });

  test('close is idempotent: a second and a concurrent close share the first, and ask once', async () => {
    const { db, log, end } = await opened({ onClose: 'answer', onTerminate: 'hold' });
    const results: number[] = [];
    void db.close().then(() => results.push(1));
    void db.close().then(() => results.push(2));
    await flush();
    expect(results).toEqual([2]); // the second sees `closed` and returns at once; the first waits for the exit
    end();
    await flush();
    expect(results).toEqual([2, 1]);
    await db.close();
    expect(log).toEqual(['start', 'close asked', 'terminate', 'exit']);
  });

  test('an open that fails is terminated without being asked, and the open waits for the exit', async () => {
    const clock = manualClock();
    const worker = fake({
      onClose: 'silent',
      onTerminate: 'exit',
      ready: { kind: 'ready', failure: { kind: 'failed', message: 'nope' } },
    });
    await expect(
      openWorkerDb({ workers: worker.workers, url: new URL('file:///fake.worker.ts'), def: Store, clock }),
    ).rejects.toThrow('nope');
    expect(worker.log).toEqual(['start', 'terminate', 'exit']);
  });
});

describe('a restart waits for the old thread to end before it opens a new one', () => {
  test('a stuck worker is terminated; the new worker starts only after the old one has exited', async () => {
    const { db, clock, log, end } = await opened({ onClose: 'answer', onTerminate: 'hold' }, 100);
    const stuck = db.read('SELECT 1'); // never answered: the worker is stuck
    clock.advance(500); // 5 x the deadline: the watchdog fires
    await flush();
    expect(log).toEqual(['start', 'terminate']); // no second start while the old thread is still alive
    end();
    await flush();
    expect(log).toEqual(['start', 'terminate', 'exit', 'start']);
    expect(await stuck).toEqual({ ok: false, error: { kind: 'timeout' } });
    expect(db.health().restarts).toBe(1);
  });

  test('a close that arrives during the restart waits for the same teardown', async () => {
    const { db, clock, log, end } = await opened({ onClose: 'answer', onTerminate: 'hold' }, 100);
    void db.read('SELECT 1');
    clock.advance(500);
    await flush();
    let done = false;
    void db.close().then(() => (done = true));
    await flush();
    expect(done).toBe(false); // the old thread is still alive: closed means released
    end();
    await flush();
    expect(done).toBe(true);
    expect(log.filter(entry => entry === 'terminate')).toHaveLength(1);
  });
});

describe('a file another connection holds is busy, not damaged', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  for (const store of ['sqlite', 'sqlite-cache'] as const) {
    test(`${store}: open says it is held (a plain error, never StoreDamagedError) and removes nothing`, () => {
      const dir = mkdtempSync(`${tmpdir()}/fy-held-`);
      dirs.push(dir);
      const path = join(dir, 'held.sqlite');
      const holder = new Database(path); // rollback journal: an exclusive lock blocks a reader
      holder.run('CREATE TABLE t (n INTEGER)');
      holder.run('BEGIN EXCLUSIVE');
      const def = defineState({ name: 'held', path: 'held.sqlite', store, format: 1 });
      let thrown: unknown;
      try {
        openSqlite(def, path, 'held', nodeSqliteFiles);
      } catch (error) {
        thrown = error;
      }
      holder.run('ROLLBACK');
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(StoreDamagedError);
      expect((thrown as Error).message).toContain('held by another connection');
      expect(holder.query('SELECT count(*) AS n FROM t').get()).toEqual({ n: 0 }); // the file is still there
      holder.close();
    });
  }
});
