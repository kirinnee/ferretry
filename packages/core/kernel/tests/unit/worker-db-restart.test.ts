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

  test('after the cap the store is down with a plain sentence, and nothing starts again until the retry tick', async () => {
    const { db, clock, worker } = await open();
    for (let step = 0; step < 12 && db.health().state !== 'down'; step++) {
      await flush();
      if (db.health().state !== 'down') clock.advance(DB_LIMITS.restartBackoffMaxMs);
    }
    await flush();
    const health: WorkerHealth = db.health();
    expect(health.state).toBe('down');
    expect(health.lastError).toStartWith(
      `the database worker keeps dying: it ended ${DB_LIMITS.restartQuickDeaths} times in a row within ${DB_LIMITS.restartStableMs / 1000} s of opening; the last time: the database worker ended (code 1); retrying every 5 min`,
    );
    const started = worker.state.starts;
    clock.advance(DB_LIMITS.downRetryMs - 1);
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

  test('a long healthy life before a stall forgives earlier quick deaths: one more quick death is not the cap', async () => {
    const { db, clock, worker } = await open({ dying: false });
    for (let quick = 0; quick < DB_LIMITS.restartQuickDeaths - 1; quick++) {
      worker.die();
      await flush();
      clock.advance(1_000 /* the longest of the first four waits: every life stays quick */);
      await flush();
    }
    expect(db.health().state).toBe('up'); // four quick deaths on the books
    clock.advance(6 * 60 * 60 * 1000); // hours of healthy running
    void db.read('select 1'); // never answered: the watchdog restarts the worker (a stall, not an exit)
    clock.advance(DB_LIMITS.watchdogDeadlines * 2_000);
    await flush();
    expect(db.health().state).toBe('up');
    clock.advance(1_000); // the new worker lives well under restartStableMs
    worker.die();
    await flush();
    expect(db.health().state).toBe('up'); // the first death of a new series: reopened at once, not down
    expect(db.health().lastError ?? '').not.toContain('keeps dying');
    await db.close();
  });

  test('stalls between quick exits do not forgive them: five short lives in a row still reach down', async () => {
    const { db, clock, worker } = await open({ dying: false });
    for (let cycle = 0; cycle < DB_LIMITS.restartQuickDeaths - 1; cycle++) {
      void db.read('select 1');
      clock.advance(DB_LIMITS.watchdogDeadlines * 2_000); // a stall well under restartStableMs
      await flush();
      expect(db.health().state).toBe('up');
      worker.die(); // a quick exit
      await flush();
      clock.advance(
        1_000 /* the longest of the first four waits; with the stall, every life stays under restartStableMs */,
      );
      await flush();
      expect(db.health().state).toBe('up');
    }
    void db.read('select 1');
    clock.advance(DB_LIMITS.watchdogDeadlines * 2_000);
    await flush();
    worker.die(); // the fifth quick death
    await flush();
    expect(db.health().state).toBe('down');
    expect(db.health().lastError).toContain('keeps dying');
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

/** A worker whose behaviour each start can be told: `plan` names what the next start does. */
function scriptedWorkers(plan: Array<'open' | 'fail' | 'die' | 'hang'>) {
  const state = { starts: 0, live: 0, afterReady: undefined as (() => void) | undefined };
  const ends: Array<() => void> = [];
  const workers: WorkersPort = {
    start: () => {
      const what = plan[state.starts] ?? plan.at(-1) ?? 'open';
      state.starts += 1;
      state.live += 1;
      const messages = new Set<(message: unknown) => void>();
      const exits = new Set<(exit: WorkerExit) => void>();
      let exited = false;
      const end = (): void => {
        if (exited) return;
        exited = true;
        state.live -= 1;
        for (const listener of [...exits]) listener({ code: 1 });
      };
      ends.push(end);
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
      if (what === 'hang') return handle;
      queueMicrotask(() => {
        for (const listener of [...messages])
          listener(
            what === 'fail'
              ? { kind: 'ready', failure: { kind: 'failed', message: 'no such file' } }
              : { kind: 'ready' },
          );
        state.afterReady?.();
      });
      if (what === 'die') setImmediate(end);
      return handle;
    },
  };
  return { workers, state, die: () => ends.at(-1)?.() };
}

/** Five quick deaths (it opens each time), then whatever `after` says for each start that follows. */
async function downThen(after: Array<'open' | 'fail' | 'die' | 'hang'>, warns: string[] = []) {
  const clock = manualClock();
  const worker = scriptedWorkers(['die', 'die', 'die', 'die', 'die', ...after]);
  const workers: WorkersPort = {
    start: (url, options) => worker.workers.start(url, options),
    warn: (_store, sentence) => void warns.push(sentence),
  };
  const db = await openWorkerDb({
    workers,
    url: new URL('file:///fake.worker.ts'),
    def: Store,
    clock,
    deadlineMs: 2_000,
  });
  for (let step = 0; step < 12 && db.health().state !== 'down'; step++) {
    await flush();
    if (db.health().state !== 'down') clock.advance(DB_LIMITS.restartBackoffMaxMs);
  }
  await flush();
  expect(db.health().state).toBe('down');
  return { db, clock, worker, warns };
}

describe('a store that is down tries again every five minutes', () => {
  test('the retry interval is five minutes', () => {
    expect(DB_LIMITS.downRetryMs).toBe(300_000);
  });

  test('the doctor sentence names the retry and counts down', async () => {
    const { db, clock } = await downThen(['open']);
    expect(db.health().lastError).toContain('keeps dying');
    expect(db.health().lastError).toContain('retrying every 5 min; next try in 5 min');
    clock.advance(DB_LIMITS.downRetryMs - 60_000 - 1);
    expect(db.health().lastError).toContain('next try in 2 min');
    clock.advance(1);
    expect(db.health().lastError).toContain('next try in 1 min');
    const answered = await db.read('select 1');
    expect(answered.ok).toBe(false);
    if (!answered.ok && answered.error.kind === 'failed') expect(answered.error.message).toContain('next try in');
    await db.close();
  });

  test('five minutes later the store reopens, is up again and its deaths start fresh', async () => {
    const warns: string[] = [];
    const { db, clock, worker } = await downThen(['open'], warns);
    const started = worker.state.starts;
    clock.advance(DB_LIMITS.downRetryMs - 1);
    await flush();
    expect(worker.state.starts).toBe(started); // not before the time
    expect(db.health().state).toBe('down');
    clock.advance(1);
    await flush();
    expect(worker.state.starts).toBe(started + 1);
    expect(db.health().state).toBe('up');
    expect(db.health().lastError).toBeUndefined();
    expect(warns.at(-1)).toContain('recovered');
    // Fresh: a long life then four quick deaths in a row is not yet a cap.
    clock.advance(DB_LIMITS.restartStableMs);
    worker.die();
    await flush();
    expect(db.health().state).toBe('up');
    await db.close();
  });

  test('a retry that cannot open goes straight back to down: one launch per five minutes', async () => {
    const warns: string[] = [];
    const { db, clock, worker } = await downThen(['fail'], warns);
    const started = worker.state.starts;
    for (let tick = 1; tick <= 3; tick++) {
      clock.advance(DB_LIMITS.downRetryMs);
      await flush();
      expect(worker.state.starts).toBe(started + tick);
      expect(db.health().state).toBe('down');
      expect(db.health().lastError).toContain('no such file');
      expect(db.health().lastError).toContain('next try in 5 min');
      clock.advance(DB_LIMITS.downRetryMs - 1);
      await flush();
      expect(worker.state.starts).toBe(started + tick); // nothing between ticks
    }
    expect(warns.filter(sentence => sentence.includes('no such file')).length).toBeGreaterThanOrEqual(2);
    await db.close();
  });

  test('a retry that opens and then dies quickly is down again, not five fast restarts', async () => {
    const { db, clock, worker } = await downThen(['die']);
    const started = worker.state.starts;
    clock.advance(DB_LIMITS.downRetryMs);
    await flush(40);
    expect(worker.state.starts).toBe(started + 1);
    expect(db.health().state).toBe('down');
    expect(db.health().lastError).toContain('next try in 5 min');
    clock.advance(DB_LIMITS.restartBackoffMaxMs);
    await flush();
    expect(worker.state.starts).toBe(started + 1); // no fast restart in between
    clock.advance(DB_LIMITS.downRetryMs);
    await flush(40);
    expect(worker.state.starts).toBe(started + 2); // the next tick
    await db.close();
  });

  test('a recovered store that lived long is restarted normally again', async () => {
    const { db, clock, worker } = await downThen(['open']);
    clock.advance(DB_LIMITS.downRetryMs);
    await flush();
    expect(db.health().state).toBe('up');
    clock.advance(DB_LIMITS.restartStableMs);
    worker.die();
    await flush();
    expect(db.health().state).toBe('up');
    worker.die(); // a quick death after a long life: the first of a new series, not a return to down
    await flush();
    expect(db.health().state).toBe('restarting');
    await db.close();
  });

  test('a long healthy life ends probation even when the next restart is a stall, not an exit', async () => {
    const { db, clock, worker } = await downThen(['open']);
    clock.advance(DB_LIMITS.downRetryMs);
    await flush();
    expect(db.health().state).toBe('up'); // recovered, on probation
    clock.advance(6 * 60 * 60 * 1000); // hours of healthy running
    void db.read('select 1'); // never answered: the watchdog restarts the worker (a stall, not an exit)
    clock.advance(DB_LIMITS.watchdogDeadlines * 2_000);
    await flush();
    expect(db.health().state).toBe('up');
    clock.advance(1_000); // the new worker lives well under restartStableMs
    worker.die();
    await flush();
    expect(db.health().state).not.toBe('down'); // the normal backoff, not five minutes down
    expect(db.health().lastError ?? '').not.toContain('opened again after being down');
    await db.close();
  });

  test('a quick death during probation (a short life) still goes straight back to down', async () => {
    const { db, clock, worker } = await downThen(['open']);
    clock.advance(DB_LIMITS.downRetryMs);
    await flush();
    expect(db.health().state).toBe('up');
    clock.advance(DB_LIMITS.restartStableMs - 1);
    worker.die();
    await flush();
    expect(db.health().state).toBe('down');
    expect(db.health().lastError).toContain('opened again after being down');
    await db.close();
  });

  test('close() while waiting cancels the timer and leaves no worker', async () => {
    const { db, clock, worker } = await downThen(['open']);
    expect(clock.pending()).toBe(1);
    await db.close();
    expect(clock.pending()).toBe(0);
    expect(worker.state.live).toBe(0);
    clock.advance(10 * DB_LIMITS.downRetryMs);
    await flush();
    expect(worker.state.live).toBe(0);
    expect(worker.state.starts).toBe(5);
  });

  test('close() in the middle of a retry tears the launching worker down', async () => {
    const { db, clock, worker } = await downThen(['hang']);
    clock.advance(DB_LIMITS.downRetryMs);
    await flush();
    expect(worker.state.live).toBe(1); // launched, not yet open
    expect(db.health().state).toBe('down');
    await db.close();
    await flush();
    expect(worker.state.live).toBe(0);
    expect(clock.pending()).toBe(0);
    expect(db.health().state).toBe('closed');
  });

  test('a close that lands the moment a retry opens leaves no worker and no timer', async () => {
    const { db, clock, worker } = await downThen(['open']);
    let closing: Promise<void> | undefined;
    worker.state.afterReady = () => {
      closing = db.close();
    };
    clock.advance(DB_LIMITS.downRetryMs);
    await flush();
    await closing;
    expect(db.health().state).toBe('closed');
    expect(worker.state.live).toBe(0);
    expect(clock.pending()).toBe(0);
  });

  test('a damaged file is retried too, and says so', async () => {
    const clock = manualClock();
    const worker = scriptedWorkers(['open', 'open']);
    const damaged: WorkersPort = {
      start: (url, options) => {
        const handle = worker.workers.start(url, options);
        if (worker.state.starts !== 2) return handle;
        return {
          ...handle,
          onMessage: listener =>
            handle.onMessage(message =>
              (message as { kind?: string }).kind === 'ready'
                ? listener({
                    kind: 'ready',
                    failure: { kind: 'damaged', damage: { sentence: 'the file is damaged' } },
                  })
                : listener(message),
            ),
        };
      },
    };
    const db = await openWorkerDb({
      workers: damaged,
      url: new URL('file:///fake.worker.ts'),
      def: Store,
      clock,
    });
    worker.die();
    await flush();
    expect(db.health().state).toBe('down');
    expect(db.health().lastError).toContain('next try in 5 min');
    clock.advance(DB_LIMITS.downRetryMs);
    await flush();
    expect(db.health().state).toBe('up');
    await db.close();
  });
});
