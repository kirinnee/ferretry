/**
 * A worker that opens fine and then dies must not be restarted in a tight loop: every restart waits (250 ms doubling), a
 * worker that lived under `restartStableMs` counts as a failed attempt, and after `restartQuickDeaths` of them in a row
 * the store is `down` with a sentence. A fake worker and a manual clock: nothing here depends on real time.
 */
import { describe, expect, test } from 'bun:test';
import {
  defineState,
  type Cancel,
  type StoreHealth,
  type Clock,
  type WorkerExit,
  type WorkerHandle,
  type WorkersPort,
} from '../../contract/index.ts';
import { openWorkerDb } from '../../worker-db/index.ts';
import { DB_LIMITS, type WorkerHealth } from '../../worker-db/protocol.ts';

const Store = defineState({ name: 'wdr', path: 'wdr.sqlite', store: 'sqlite', format: 1 });

function manualClock(): Pick<Clock, 'nowMs' | 'after' | 'sleep'> & {
  advance(ms: number): void;
  pending(): number;
} {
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
      for (const timer of [...timers].sort((a, b) => a.at - b.at))
        if (timer.at <= now) {
          timers.delete(timer);
          timer.fn();
        }
    },
    pending: () => timers.size,
  };
}

const flush = async (turns = 8): Promise<void> => {
  for (let turn = 0; turn < turns; turn++) await new Promise<void>(resolve => setImmediate(resolve));
};

/** A worker that says `ready`, then (while `dying`) ends on the next turn with `exit`. A hard stop at `starts > 60` keeps a runaway loop finite. */
function fakeWorkers(dying = true) {
  const state = { starts: 0, dying, exit: { code: 1 } as WorkerExit };
  let ends: (() => void) | undefined;
  const workers: WorkersPort = {
    start: () => {
      state.starts += 1;
      const messages = new Set<(message: unknown) => void>();
      const exits = new Set<(exit: WorkerExit) => void>();
      let exited = false;
      const end = (): void => {
        if (exited) return;
        exited = true;
        for (const listener of [...exits]) listener(state.exit);
      };
      ends = end;
      const handle: WorkerHandle = {
        post: message => {
          if ((message as { op?: unknown }).op === 'close')
            for (const listener of [...messages]) listener({ kind: 'closed' });
        },
        onMessage: listener => {
          messages.add(listener);
          return () => void messages.delete(listener);
        },
        onExit: listener => {
          exits.add(listener);
          return () => void exits.delete(listener);
        },
        terminate: async () => {
          queueMicrotask(end);
        },
      };
      queueMicrotask(() => {
        for (const listener of [...messages]) listener({ kind: 'ready' });
      });
      if (state.dying && state.starts <= 60) setImmediate(end);
      return handle;
    },
  };
  return { workers, state, die: () => ends?.() };
}

async function open(options: { dying?: boolean; workers?: WorkersPort } = {}) {
  const clock = manualClock();
  const worker = fakeWorkers(options.dying ?? true);
  const db = await openWorkerDb({
    workers: options.workers ?? worker.workers,
    url: new URL('file:///fake.worker.ts'),
    def: Store,
    clock,
    deadlineMs: 2_000,
  });
  return { db, clock, worker };
}

describe('a worker that opens and then dies', () => {
  test('is not restarted in a tight loop: the second restart waits for a timer', async () => {
    const { db, worker } = await open();
    await flush(40);
    // One start to open, one at once for the first death, then the next waits 250 ms: never a runaway.
    expect(worker.state.starts).toBeLessThanOrEqual(3);
    expect(db.health().state).toBe('restarting');
    await db.close();
  });

  test('the wait grows 250, 500, 1000 ms across restarts, then the fifth quick death stops it', async () => {
    const { db, clock, worker } = await open();
    await flush();
    expect(worker.state.starts).toBe(2); // opened, restarted at once
    await flush();
    clock.advance(249);
    await flush();
    expect(worker.state.starts).toBe(2);
    clock.advance(1);
    await flush();
    expect(worker.state.starts).toBe(3);
    clock.advance(499);
    await flush();
    expect(worker.state.starts).toBe(3);
    clock.advance(1);
    await flush();
    expect(worker.state.starts).toBe(4);
    clock.advance(999);
    await flush();
    expect(worker.state.starts).toBe(4);
    clock.advance(1);
    await flush();
    expect(worker.state.starts).toBe(5);
    expect(db.health().state).toBe('down');
    await db.close();
  });

  test('after the cap the store is down with a plain sentence, and nothing starts again', async () => {
    const { db, clock, worker } = await open();
    for (let step = 0; step < 12; step++) {
      await flush();
      clock.advance(DB_LIMITS.restartBackoffMaxMs);
    }
    await flush();
    const health: WorkerHealth = db.health();
    expect(health.state).toBe('down');
    expect(health.lastError).toBe(
      `the database worker keeps dying: it ended ${DB_LIMITS.restartQuickDeaths} times in a row within ${DB_LIMITS.restartStableMs / 1000} s of opening; the last time: the database worker ended (code 1)`,
    );
    const started = worker.state.starts;
    clock.advance(10 * DB_LIMITS.restartBackoffMaxMs);
    await flush();
    expect(worker.state.starts).toBe(started);
    const answered = await db.read('select 1');
    expect(answered.ok).toBe(false);
    await db.close();
  });

  test('close() works from the capped state: no timer is left and the state is closed', async () => {
    const { db, clock } = await open();
    for (let step = 0; step < 12; step++) {
      await flush();
      clock.advance(DB_LIMITS.restartBackoffMaxMs);
    }
    await flush();
    expect(db.health().state).toBe('down');
    await db.close();
    expect(db.health().state).toBe('closed');
    expect(clock.pending()).toBe(0);
    await db.close(); // idempotent
  });

  test('close() during a backoff wait fails what is parked and leaves no timer', async () => {
    const { db, clock } = await open();
    await flush();
    await flush();
    expect(db.health().state).toBe('restarting');
    const parked = db.read('select 1');
    expect(db.inflight()).toBe(1);
    await db.close();
    const answer = await parked;
    expect(answer.ok).toBe(false);
    expect(db.inflight()).toBe(0);
    expect(clock.pending()).toBe(0);
  });

  test('a call waiting when the store goes down is failed with the sentence', async () => {
    const { db, clock } = await open();
    await flush();
    const waiting = db.read('select 1', [], { deadlineMs: 10 * DB_LIMITS.restartBackoffMaxMs });
    for (let step = 0; step < 12; step++) {
      await flush();
      clock.advance(DB_LIMITS.restartBackoffMaxMs);
    }
    const answer = await waiting;
    expect(answer.ok).toBe(false);
    if (!answer.ok && answer.error.kind === 'failed') expect(answer.error.message).toContain('keeps dying');
    await db.close();
  });
});

describe('a worker that lived long enough', () => {
  test('resets the backoff: each death restarts at once and the store is never capped', async () => {
    const { db, clock, worker } = await open({ dying: false });
    for (let round = 1; round <= DB_LIMITS.restartQuickDeaths + 3; round++) {
      clock.advance(DB_LIMITS.restartStableMs);
      worker.die();
      await flush();
      expect(worker.state.starts).toBe(round + 1);
      expect(db.health().state).toBe('up');
    }
    expect(db.health().restarts).toBe(DB_LIMITS.restartQuickDeaths + 3);
    await db.close();
  });

  test('a long life after quick deaths forgives them', async () => {
    const { db, clock, worker } = await open({ dying: false });
    for (let quick = 0; quick < DB_LIMITS.restartQuickDeaths - 1; quick++) {
      worker.die();
      await flush();
      clock.advance(DB_LIMITS.restartBackoffMaxMs - 1); // under the stable window: still a quick life
      clock.advance(1);
      await flush();
    }
    expect(db.health().state).toBe('up');
    clock.advance(DB_LIMITS.restartStableMs);
    worker.die();
    await flush();
    expect(db.health().state).toBe('up');
    await db.close();
  });
});

describe('a worker that stalls but does not exit', () => {
  test('is restarted by the watchdog again and again, and the store is never down', async () => {
    const { db, clock, worker } = await open({ dying: false });
    const rounds = DB_LIMITS.restartQuickDeaths * 3;
    for (let round = 1; round <= rounds; round++) {
      void db.read('select 1'); // a call the worker never answers: the watchdog fires after its deadlines
      clock.advance(DB_LIMITS.watchdogDeadlines * 2_000);
      await flush();
      expect(db.health().state).toBe('up'); // reopened at once, never waiting on a backoff, never capped
      expect(worker.state.starts).toBe(round + 1);
    }
    expect(db.health().restarts).toBe(rounds);
    expect(db.health().lastError).toBe(
      `the database worker gave no answer for ${DB_LIMITS.watchdogDeadlines * 2_000} ms`,
    );
    await db.close();
  });

  test('a stall after real deaths does not add to them: the cap counts exits only', async () => {
    const { db, clock, worker } = await open({ dying: false });
    for (let quick = 0; quick < DB_LIMITS.restartQuickDeaths - 1; quick++) {
      worker.die();
      await flush();
      clock.advance(1_000 /* the longest of the first four waits: every life stays quick */);
      await flush();
    }
    expect(db.health().state).toBe('up');
    void db.read('select 1');
    clock.advance(DB_LIMITS.watchdogDeadlines * 2_000);
    await flush();
    expect(db.health().state).toBe('up'); // the stall is not a death; one more real death would be the cap
    await db.close();
  });
});

describe('the first death after a long life', () => {
  test('restarts at once, and the next quick death waits 250 ms (not two restarts at once)', async () => {
    const { db, clock, worker } = await open({ dying: false });
    clock.advance(DB_LIMITS.restartStableMs);
    worker.die();
    await flush();
    expect(worker.state.starts).toBe(2); // the first death of a new series: at once
    worker.die();
    await flush();
    expect(worker.state.starts).toBe(2); // the second waits for its 250 ms
    clock.advance(249);
    await flush();
    expect(worker.state.starts).toBe(2);
    clock.advance(1);
    await flush();
    expect(worker.state.starts).toBe(3);
    await db.close();
  });
});

describe('the store reports itself through the port', () => {
  test('a port that tracks sees the health, and a warn is rate-limited', async () => {
    const warns: string[] = [];
    const tracked: Array<() => StoreHealth> = [];
    let stopped = 0;
    const worker = fakeWorkers(true);
    const workers: WorkersPort = {
      start: (url, options) => worker.workers.start(url, options),
      track: (store, health) => {
        expect(store).toBe('wdr');
        tracked.push(health);
        return () => void stopped++;
      },
      warn: (_store, sentence) => void warns.push(sentence),
    };
    const { db, clock } = await open({ workers });
    expect(tracked).toHaveLength(1);
    for (let step = 0; step < 12; step++) {
      await flush();
      clock.advance(DB_LIMITS.restartBackoffMaxMs);
    }
    await flush();
    expect(tracked[0]?.().state).toBe('down');
    // Every restart is told at most once a minute, and the stop is always told.
    expect(warns.length).toBeGreaterThanOrEqual(2);
    expect(warns.length).toBeLessThan(DB_LIMITS.restartQuickDeaths + 1);
    expect(warns.at(-1)).toContain('keeps dying');
    await db.close();
    expect(stopped).toBe(1);
  });
});
