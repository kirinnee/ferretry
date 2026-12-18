/**
 * The main thread's end: one database worker per plugin store. The main thread only posts a message and decodes the
 * answer; it never opens the file, never runs a statement and never waits without a bound.
 *
 *   - Every call has a deadline (2 s): a miss answers `timeout`. A deadline does NOT free the worker (bun:sqlite is
 *     synchronous), so the call keeps its place in the queue until the worker really answers.
 *   - At most 64 calls are in flight per database; the 65th answers `busy` at once.
 *   - A sweep is chunked (500 rows per transaction) and yields to the event loop between chunks.
 *   - A file at its previous format is upgraded by its worker: the added columns at open, the backfill as `upgrade` calls
 *     this end sends (CORE-76b); every other call answers `upgrading` with a percent until the last batch commits.
 *   - An appended schema tail (a `CREATE INDEX` over a big table) is NEVER built inside the open deadline (CORE-78): the
 *     worker says `ready{tail}` at once and this end sends one `tail` call per statement, each with `tailDeadlineMs`
 *     (and the watchdog that long too: a build is not stuck). Every other call answers `upgrading` (no percent) from
 *     here, without waiting behind the build.
 *   - The worker is supervised. When its thread exits, or its oldest unanswered call is 5× its deadline old (the worker
 *     answers in order, so it is stuck), it is terminated and opened again with a backoff; the file is WAL, so killing
 *     it mid-transaction loses nothing that was committed. Calls it held answer `timeout` (the outcome is unknown: retry
 *     with the same request id). A call made while the worker is being reopened waits, bounded by its own deadline.
 *   - `close()` MEANS the file is released (CORE-80): the worker is asked to close its database and answer `closed`
 *     (bounded by the call deadline), then terminated, and `close()` resolves when the thread has really ended
 *     (bounded, 2 s). A restart waits for the old thread's exit the same way before it opens a new worker, and a new
 *     worker's open that finds the file still held is retried with the normal backoff, never marked damaged. A
 *     statement already inside sqlite cannot be interrupted: past the bounds the thread may still hold the file.
 *   - A store that is `down` does not stay down: every `downRetryMs` (5 min) it launches ONE worker. If that opens, the
 *     store is `up` again (a warn says so) on probation: a quick death then returns it to `down` at once, never five more
 *     fast restarts. If it cannot open, it waits another tick. Callers meanwhile fail fast with a sentence that says when
 *     the next try is; `close()` cancels the timer and tears down a worker that is mid-retry.
 */
import { type Result, err, milliseconds, ok } from '@ferretry/std';
import type { Cancel, Clock, StateFileDef, WorkerHandle, WorkersPort } from '../contract/index.ts';
import { StoreDamagedError } from '../host/state/errors.ts';
import {
  type ChangesAnswer,
  type ClaimAnswer,
  DB_LIMITS,
  type DbFailure,
  type DbRequest,
  type DbResult,
  type Mutation,
  type MutationAnswer,
  type ReadStep,
  type ReleaseAnswer,
  type SweepAnswer,
  type TailAnswer,
  type UpgradeAnswer,
  type WireClose,
  type WireReply,
  sharedClockMs,
  type WorkerHealth,
} from './protocol.ts';

/** How long the main thread spent on one message: the encode and post, or the decode of an answer. */
export interface MainSlice {
  readonly phase: 'post' | 'reply';
  readonly ms: number;
}

export interface OpenWorkerDbOptions {
  readonly workers: WorkersPort;
  /** The plugin's worker module (one `serveWorkerDb` call). */
  readonly url: URL;
  /** Must be `store: 'sqlite'`: a `sqlite-cache` file is wiped on a format change, which would lose the request log. */
  readonly def: StateFileDef;
  /** The grant's member name, for a collection file. */
  readonly name?: string;
  /** `nowMs` stamps rows; the worker keeps no clock of its own. */
  readonly clock: Pick<Clock, 'nowMs' | 'after' | 'sleep'>;
  readonly deadlineMs?: number;
  /** How long one appended schema statement may build before the worker is treated as stuck (default 30 min). */
  readonly tailDeadlineMs?: number;
  readonly queueMax?: number;
  /** The oldest unanswered call this many deadlines old restarts the worker (default 5). */
  readonly watchdogDeadlines?: number;
  /** Tries an outbox effect gets before it is `dead` (default 10). */
  readonly maxAttempts?: number;
  /** Told how long each post and each reply took on this thread (the never-block measure). */
  readonly observe?: (slice: MainSlice) => void;
  /** Clock for observed slices only (default wall time); does not stamp rows or drive deadlines. */
  readonly sliceNowMs?: () => number;
}

export interface CallOptions {
  readonly deadlineMs?: number;
}

/** What a `settle` may also say: `only` makes it touch the row only while the row's result is exactly that text. */
interface SettleOptions extends CallOptions {
  readonly only?: string;
}

export interface WorkerDb {
  /** A point read: ≤ 1 MiB of JSON back. */
  read<Row>(sql: string, params?: readonly unknown[], options?: CallOptions): Promise<DbResult<readonly Row[]>>;
  /** A list read: the statement must carry a LIMIT; ≤ 256 KiB of JSON back. */
  page<Row>(sql: string, params?: readonly unknown[], options?: CallOptions): Promise<DbResult<readonly Row[]>>;
  /** One transaction: replay check, statements (guarded ones too), change marks, request row, outbox effects. */
  mutate(mutation: Mutation, options?: CallOptions): Promise<DbResult<MutationAnswer>>;
  /** Leases effects that are due, as many as fit the answer cap; each carries the lease token `complete`/`release` need. */
  claim(limit: number, leaseMs: number, options?: CallOptions): Promise<DbResult<ClaimAnswer>>;
  /** The effect was delivered: forget it. `lease-lost` when this holder's lease ran out and another claimed it. */
  complete(effectId: string, leaseToken: number, options?: CallOptions): Promise<DbResult<null>>;
  /** The delivery failed: claim it again at `retryAt`, or move it to `dead` when its tries are used up. */
  release(
    effectId: string,
    leaseToken: number,
    retryAt: number,
    options?: CallOptions,
  ): Promise<DbResult<ReleaseAnswer>>;
  changesSince(since: number, limit: number, options?: CallOptions): Promise<DbResult<ChangesAnswer>>;
  /** The whole 7-day sweep, chunk by chunk; the rows removed. */
  sweep(): Promise<DbResult<number>>;
  /** Calls posted (or waiting for a restart) and not yet answered; an expired posted call still counts. */
  inflight(): number;
  health(): WorkerHealth;
  close(): Promise<void>;
}

/**
 * A `WorkerDb` that can also read several rows in ONE transaction (what `openWorkerDb` returns, so a plugin's fake of
 * `WorkerDb` need not know it): the rows of one moment of the file, never a row of one version beside a row of another.
 */
export interface SnapshotWorkerDb extends WorkerDb {
  /** Several point or page reads in ONE transaction: one moment of the file, answered in the order asked. */
  readTx(steps: readonly ReadStep[], options?: CallOptions): Promise<DbResult<readonly (readonly unknown[])[]>>;
}

/**
 * A `WorkerDb` that can also end a request row on its own: what the kernel's receipts use (`openWorkerDb` returns it, so a
 * plugin's fake of `WorkerDb` need not know it). `result` rewrites what a repeat answers, `null` forgets the row; `digest`
 * guards it to that request; the answer is the rows changed.
 */
export interface SettlingWorkerDb extends SnapshotWorkerDb {
  settle(
    caller: string,
    requestId: string,
    digest: string | undefined,
    result: string | null,
    options?: SettleOptions,
  ): Promise<DbResult<number>>;
}

interface Waiting {
  settled: boolean;
  readonly settle: (result: DbResult<unknown>) => void;
  cancel: Cancel;
  readonly request: DbRequest;
  readonly at: number;
  readonly startedAt: number;
  readonly deadlineMs: number;
}

interface Running {
  readonly handle: WorkerHandle;
  readonly cancels: Cancel[];
  /** Settles when the thread has really ended (its exit event), whoever ended it. */
  readonly exit: Promise<void>;
  exited: boolean;
  /** The worker said `ready` with an open file: only such a worker is asked to close its database. */
  ready: boolean;
  /** The one teardown of this worker: a second asker (a close during a restart) waits on the same one. */
  tearing?: Promise<void>;
}

const failed = (message: string): DbFailure => ({ kind: 'failed', message });

const sentenceOf = (failure: DbFailure): string =>
  failure.kind === 'failed' ? failure.message : failure.kind === 'damaged' ? failure.damage.sentence : failure.kind;

/** Opens the store's worker. A damaged file throws the kernel's `StoreDamagedError`; nothing is wiped or migrated. */
export async function openWorkerDb(options: OpenWorkerDbOptions): Promise<SettlingWorkerDb> {
  if (options.def.store !== 'sqlite')
    throw new Error(
      `worker-db needs a \`store: 'sqlite'\` file, not '${options.def.store}': a cache file is wiped on a format change, which would lose the request log and the outbox`,
    );
  const { clock, observe } = options;
  const sliceNowMs = options.sliceNowMs ?? (() => performance.now());
  const deadlineMs = options.deadlineMs ?? DB_LIMITS.deadlineMs;
  const tailDeadlineMs = options.tailDeadlineMs ?? DB_LIMITS.tailDeadlineMs;
  const queueMax = options.queueMax ?? DB_LIMITS.queueMax;
  const maxAttempts = options.maxAttempts ?? DB_LIMITS.maxAttempts;
  const watchdogDeadlines = options.watchdogDeadlines ?? DB_LIMITS.watchdogDeadlines;
  const closeDeadlineMs = options.deadlineMs ?? DB_LIMITS.closeDeadlineMs;
  const exitDeadlineMs = DB_LIMITS.exitDeadlineMs;
  const waiting = new Map<number, Waiting>();
  const parked: Waiting[] = [];
  let sequence = 0;
  let generation = 0;
  let state: WorkerHealth['state'] = 'restarting';
  let restarts = 0;
  let lastError: string | undefined;
  let deadEffects = 0;
  let current: Running | undefined;
  let watchdog: Cancel | undefined;
  let backoff: (() => void) | undefined;
  let upgrading = false;
  let building = false;
  let upgradePercent = 0;
  let driving = 0;
  /** Quick deaths in a row (a worker that ended within `restartStableMs` of opening), kept across restarts: the backoff and the cap read it. */
  let deaths = 0;
  /** When the current worker became ready; the next death is quick or not by how long ago. */
  let upSince: number | undefined;
  let toldAt: number | undefined;
  let untrack: Cancel | undefined;
  /** The slow retry of a `down` store: its timer, when it fires, and whether an attempt is in flight. */
  let retryTimer: Cancel | undefined;
  let nextRetryAt: number | undefined;
  let retrying = false;
  /** A store that came back from `down` is on probation: its next quick death is `down` at once, not five fast restarts. */
  let probation = false;
  const store = options.name === undefined ? options.def.name : `${options.def.name}/${options.name}`;

  /** Resolves when `promise` does or after `ms`, whichever is first: a wait on a worker is never unbounded. */
  const bounded = (promise: Promise<unknown>, ms: number): Promise<void> =>
    new Promise<void>(resolve => {
      const stop = clock.after(milliseconds(ms), resolve);
      void promise.then(() => {
        stop();
        resolve();
      });
    });

  /** Asks a healthy worker to close its database and waits (bounded) for `closed`, or for the thread to end. */
  const askClosed = async (running: Running): Promise<void> => {
    let off: Cancel | undefined;
    const closed = new Promise<void>(resolve => {
      off = running.handle.onMessage(message => {
        if ((message as WireReply).kind === 'closed') resolve();
      });
    });
    running.handle.post({ op: 'close' } satisfies WireClose);
    await bounded(Promise.race([closed, running.exit]), closeDeadlineMs);
    off?.();
  };

  /**
   * Stops a worker and resolves only when its thread has really ended (CORE-80), both waits bounded: `terminate()`
   * answers before the thread has stopped, and a file a stopped-but-not-gone thread holds is "database is locked" for
   * whoever opens it next, a new worker included. `ask` first has the worker close its database itself (a close, not a
   * restart: a stuck worker would not answer). A statement already inside sqlite cannot be interrupted, so past the
   * bound the thread may still hold the file (declared GAP). Idempotent: every caller gets the one teardown.
   */
  const teardown = (running: Running | undefined, ask = false): Promise<void> => {
    if (running === undefined) return Promise.resolve();
    running.tearing ??= (async () => {
      for (const cancel of running.cancels) cancel();
      if (ask && running.ready && !running.exited) await askClosed(running);
      if (running.exited) return;
      await running.handle.terminate().catch(() => undefined);
      await bounded(running.exit, exitDeadlineMs);
    })();
    return running.tearing;
  };

  /** One sentence to the host's log; a restart is told at most once a minute (a worker that keeps dying must not flood it), the stop always. */
  const say = (sentence: string, always: boolean): void => {
    const now = clock.nowMs();
    if (!always && toldAt !== undefined && now - toldAt < DB_LIMITS.restartLogEveryMs) return;
    toldAt = now;
    options.workers.warn?.(store, sentence);
  };

  const disarm = (): void => {
    watchdog?.();
    watchdog = undefined;
  };

  const settleAll = (list: Iterable<Waiting>, failure: DbFailure): void => {
    for (const wait of [...list]) {
      wait.cancel();
      if (!wait.settled) wait.settle(err(failure));
    }
  };

  /** Starts a worker and waits for it to be ready: the error that stopped it, or nothing. */
  async function launch(): Promise<Error | undefined> {
    const mine = ++generation;
    const handle = options.workers.start(options.url, {
      state: [options.name === undefined ? options.def : { def: options.def, name: options.name }],
    });
    let gone: () => void = () => undefined;
    const running: Running = {
      handle,
      cancels: [],
      exit: new Promise<void>(resolve => {
        gone = resolve;
      }),
      exited: false,
      ready: false,
    };
    handle.onExit(() => {
      running.exited = true;
      gone();
    });
    current = running;
    let onReady: ((reply: Extract<WireReply, { kind: 'ready' }>) => void) | undefined;
    const opened = new Promise<Extract<WireReply, { kind: 'ready' }> | undefined>(resolve => {
      const stop = clock.after(milliseconds(DB_LIMITS.openDeadlineMs), () => resolve(undefined));
      running.cancels.push(stop);
      onReady = reply => {
        stop();
        resolve(reply);
      };
      running.cancels.push(
        handle.onExit(() => {
          stop();
          resolve(undefined);
        }),
      );
    });
    running.cancels.push(
      handle.onMessage(message => {
        if (mine !== generation) return;
        const started = sliceNowMs();
        const reply = message as WireReply;
        if (reply.kind === 'ready') onReady?.(reply);
        else if (reply.kind === 'answer') {
          const wait = waiting.get(reply.id);
          if (wait !== undefined) {
            waiting.delete(reply.id);
            wait.cancel();
            if (!wait.settled) wait.settle(reply.ok ? ok(reply.value) : err(reply.failure));
          }
          arm(); // progress: the head's clock starts again
        }
        observe?.({ phase: 'reply', ms: sliceNowMs() - started });
      }),
      handle.onExit(exit => {
        if (mine !== generation || state !== 'up') return; // an open that failed reports itself
        void restart(
          `the database worker ended (code ${exit.code}${exit.reason === undefined ? '' : `: ${exit.reason}`})`,
          true,
        );
      }),
    );
    const ready = await opened;
    upgrading = ready?.upgrading === true;
    building = ready?.tail === true;
    if (upgrading) upgradePercent = ready?.percent ?? 0;
    if (ready === undefined) {
      await teardown(running);
      return new Error('the database worker did not open its file in time');
    }
    if (ready.failure !== undefined) {
      await teardown(running);
      return ready.failure.kind === 'damaged'
        ? new StoreDamagedError(ready.failure.damage)
        : new Error(ready.failure.kind === 'failed' ? ready.failure.message : ready.failure.kind);
    }
    running.ready = true;
    return undefined;
  }

  /** The sentence a `down` store gives: why, and when it will try again (never a clock time: minutes from now). */
  const downSentence = (): string => {
    const base = lastError ?? 'the database worker is down';
    if (retrying) return `${base}; trying to open it again now`;
    if (nextRetryAt === undefined) return base;
    const minutes = Math.max(1, Math.ceil((nextRetryAt - clock.nowMs()) / 60_000));
    return `${base}; retrying every ${DB_LIMITS.downRetryMs / 60_000} min; next try in ${minutes} min`;
  };

  /** One attempt per tick: launch once. It opens (the store is `up` on probation) or it goes back to `down` for another tick. */
  async function retryOnce(): Promise<void> {
    if (state !== 'down') return;
    retrying = true;
    const failure = await launch();
    retrying = false;
    if (state !== 'down') {
      await teardown(current); // closed meanwhile
      return;
    }
    if (failure !== undefined) {
      lastError = `the database worker could not be opened again: ${failure.message}`;
      scheduleRetry();
      say(downSentence(), false);
      return;
    }
    restarts += 1;
    state = 'up';
    deaths = 0;
    probation = true;
    upSince = clock.nowMs();
    nextRetryAt = undefined;
    lastError = undefined;
    say('the database worker recovered: it opened again after being down', true);
    if (upgrading || building) void drive(); // a killed worker resumes from its cursor row and its schema hash
  }

  function scheduleRetry(): void {
    nextRetryAt = clock.nowMs() + DB_LIMITS.downRetryMs;
    retryTimer = clock.after(milliseconds(DB_LIMITS.downRetryMs), () => {
      retryTimer = undefined;
      void retryOnce();
    });
  }

  /** The store stops being restarted: callers fail fast with the sentence, and one slow retry is scheduled. */
  function goDown(reason: string, always: boolean): void {
    state = 'down';
    lastError = reason;
    scheduleRetry();
    const sentence = downSentence();
    say(sentence, always);
    settleAll(parked.splice(0), failed(sentence));
  }

  /**
   * Terminates the worker, fails what it held (`timeout`: the outcome is unknown) and opens a new one with a backoff.
   * A REAL EXIT (`quick`, the `onExit` path only) keeps a backoff across restarts: a worker that ended within
   * `restartStableMs` of opening is a failed attempt even though it opened, so a worker that opens and then dies is never
   * restarted in a tight loop; one that lived long enough forgives them. After `restartQuickDeaths` quick deaths in a row
   * the store is `down` with a sentence, not restarted again. A watchdog restart (a stall, already bounded at several
   * deadlines each) is not an exit: it neither counts toward the cap nor waits, so a stall that clears recovers.
   */
  async function restart(reason: string, quick = false): Promise<void> {
    if (state !== 'up') return;
    state = 'restarting';
    lastError = reason;
    disarm();
    settleAll(waiting.values(), { kind: 'timeout' });
    waiting.clear();
    // A long life ends probation and forgives the earlier deaths on ANY restart path (a stall included): a quick death
    // after it is the first of a new series (1), and a stall after it leaves none on the books (0).
    const lived = upSince !== undefined && clock.nowMs() - upSince >= DB_LIMITS.restartStableMs;
    if (lived) probation = false;
    if (quick) deaths = lived ? 1 : deaths + 1;
    else if (lived) deaths = 0;
    upSince = undefined;
    await teardown(current);
    if (state !== 'restarting') return; // closed meanwhile
    if (quick && probation) {
      goDown(
        `the database worker opened again after being down but ended within ${DB_LIMITS.restartStableMs / 1000} s; the last time: ${reason}`,
        true,
      );
      return;
    }
    if (quick && deaths >= DB_LIMITS.restartQuickDeaths) {
      goDown(
        `the database worker keeps dying: it ended ${deaths} times in a row within ${DB_LIMITS.restartStableMs / 1000} s of opening; the last time: ${reason}`,
        true,
      );
      return;
    }
    const first = quick ? Math.max(0, deaths - 1) : 0;
    const waitFor = (attempt: number): number =>
      attempt === 0 ? 0 : Math.min(DB_LIMITS.restartBackoffMaxMs, 250 * 2 ** (attempt - 1));
    say(`${reason}; opening it again${first === 0 ? ' at once' : ` in ${waitFor(first)} ms`}`, false);
    for (let attempt = first; ; attempt++) {
      if (attempt > 0)
        await new Promise<void>(resolve => {
          const cancel = clock.after(milliseconds(waitFor(attempt)), resolve);
          backoff = () => {
            cancel();
            resolve();
          };
        });
      backoff = undefined;
      if (state !== 'restarting') return; // closed meanwhile
      const failure = await launch();
      if (state !== 'restarting') {
        await teardown(current);
        return;
      }
      if (failure === undefined) {
        restarts += 1;
        state = 'up';
        upSince = clock.nowMs();
        for (const wait of parked.splice(0)) if (!wait.settled) post(wait);
        if (upgrading || building) void drive(); // a killed worker resumes from its cursor row and its schema hash
        return;
      }
      lastError = failure.message;
      if (failure instanceof StoreDamagedError) {
        goDown(failure.message, true);
        return;
      }
    }
  }

  /** The worker answers in order: if the oldest call has gone 5× its deadline with no answer at all, it is stuck. */
  function arm(): void {
    disarm();
    const head = waiting.values().next().value;
    if (head === undefined || state !== 'up') return;
    // A schema statement that builds is not stuck for 5 deadlines: it has its own, long one (CORE-78).
    const isTail = head.request.op === 'tail';
    const after = isTail ? head.deadlineMs : watchdogDeadlines * head.deadlineMs;
    watchdog = clock.after(milliseconds(after), () => {
      void restart(
        isTail
          ? `the database worker did not finish building a schema statement in ${after} ms`
          : `the database worker gave no answer for ${after} ms`,
      );
    });
  }

  function post(wait: Waiting): void {
    const started = sliceNowMs();
    const id = ++sequence;
    waiting.set(id, wait);
    current?.handle.post({
      ...wait.request,
      id,
      at: wait.at,
      startedAt: wait.startedAt,
      deadlineMs: wait.deadlineMs,
    });
    if (waiting.size === 1) arm();
    observe?.({ phase: 'post', ms: sliceNowMs() - started });
  }

  const first = await launch();
  if (first !== undefined) {
    state = 'closed';
    throw first;
  }
  state = 'up';
  upSince = clock.nowMs();
  untrack = options.workers.track?.(store, () => health());

  /**
   * The backfill of the file's format step (CORE-76b): one `upgrade` call per batch, each its own transaction on the
   * worker, with a pause of four times the batch's own time between them (about a fifth of the worker's time) so the
   * queue is never starved. Another call to the store answers `upgrading` meanwhile. A restart starts a new driver.
   */
  async function drive(): Promise<void> {
    const mine = ++driving;
    while (mine === driving && state === 'up' && building) {
      const answer = await call<TailAnswer>({ op: 'tail' }, { deadlineMs: tailDeadlineMs });
      if (mine !== driving) return;
      if (!answer.ok && answer.error.kind !== 'timeout' && answer.error.kind !== 'busy') {
        building = false; // a stopped build is not "upgrading": lastError says why, and a restart builds what is left
        upgrading = false;
        lastError = sentenceOf(answer.error);
        return;
      }
      if (answer.ok && answer.value.done) building = false;
      else if (!answer.ok) await clock.sleep(milliseconds(250));
    }
    while (mine === driving && state === 'up' && upgrading) {
      const started = performance.now();
      const answer = await call<UpgradeAnswer>({ op: 'upgrade' }, { deadlineMs: 5 * deadlineMs });
      if (mine !== driving) return;
      if (!answer.ok && answer.error.kind !== 'timeout' && answer.error.kind !== 'busy') {
        upgrading = false; // a stopped file is not "upgrading 42%": lastError says why, and a restart resumes
        lastError = sentenceOf(answer.error);
        return;
      }
      if (answer.ok) upgradePercent = answer.value.percent;
      if (answer.ok && answer.value.done) {
        upgrading = false;
        return;
      }
      await clock.sleep(milliseconds(answer.ok ? Math.max(1, Math.round(4 * (performance.now() - started))) : 250));
    }
  }
  if (upgrading || building) void drive();

  function call<T>(request: DbRequest, callOptions: CallOptions = {}): Promise<DbResult<T>> {
    if (state === 'closed') return Promise.resolve(err(failed('the database is closed')));
    if (state === 'down') return Promise.resolve(err(failed(downSentence())));
    if (building && request.op !== 'tail') return Promise.resolve(err({ kind: 'upgrading' })); // never behind a build
    if (waiting.size + parked.length >= queueMax) return Promise.resolve(err({ kind: 'busy' }));
    const own = callOptions.deadlineMs ?? deadlineMs;
    return new Promise(resolve => {
      const wait: Waiting = {
        settled: false,
        settle: result => {
          wait.settled = true;
          resolve(result as DbResult<T>);
        },
        cancel: clock.after(milliseconds(own), () => {
          if (wait.settled) return;
          const at = parked.indexOf(wait);
          if (at >= 0) parked.splice(at, 1); // never posted: nothing holds its place
          wait.settle(err({ kind: 'timeout' }));
        }),
        request,
        at: clock.nowMs(),
        startedAt: sharedClockMs(),
        deadlineMs: own,
      };
      if (state === 'up') post(wait);
      else parked.push(wait);
    });
  }

  async function sweep(): Promise<DbResult<number>> {
    let total = 0;
    for (;;) {
      const chunk: Result<SweepAnswer, DbFailure> = await call<SweepAnswer>(
        { op: 'sweep' },
        { deadlineMs: 5 * deadlineMs },
      );
      if (!chunk.ok) return chunk;
      total += chunk.value.deleted;
      if (!chunk.value.more) return ok(total);
      await clock.sleep(milliseconds(1));
    }
  }

  function health(): WorkerHealth {
    return {
      state,
      restarts,
      deadEffects,
      ...(upgrading || building ? { upgrading: true as const } : {}),
      ...(upgrading && !building ? { upgradePercent } : {}),
      ...(state === 'down' ? { lastError: downSentence() } : lastError === undefined ? {} : { lastError }),
    };
  }

  return {
    read: (sql, params = [], o) => call({ op: 'read', sql, params, shape: 'point' }, o),
    page: (sql, params = [], o) => call({ op: 'read', sql, params, shape: 'page' }, o),
    readTx: (steps, o) => call({ op: 'readTx', steps }, o),
    mutate: (mutation, o) => call({ op: 'mutate', mutation }, o),
    claim: async (limit, leaseMs, o) => {
      const answer = await call<ClaimAnswer>({ op: 'claim', limit, leaseMs, maxAttempts }, o);
      if (answer.ok) deadEffects = answer.value.dead;
      return answer;
    },
    complete: (effectId, leaseToken, o) => call({ op: 'complete', effectId, leaseToken }, o),
    release: async (effectId, leaseToken, retryAt, o) => {
      const answer = await call<ReleaseAnswer>({ op: 'release', effectId, leaseToken, retryAt, maxAttempts }, o);
      if (answer.ok) deadEffects = answer.value.deadTotal;
      return answer;
    },
    settle: (caller, requestId, digest, result, o) =>
      call(
        {
          op: 'settle',
          caller,
          requestId,
          ...(digest === undefined ? {} : { digest }),
          ...(o?.only === undefined ? {} : { only: o.only }),
          result,
        },
        o,
      ),
    changesSince: (since, limit, o) => call({ op: 'changes', since, limit }, o),
    sweep,
    inflight: () => waiting.size + parked.length,
    health,
    close: async () => {
      if (state === 'closed') return;
      state = 'closed';
      untrack?.();
      disarm();
      backoff?.();
      retryTimer?.();
      retryTimer = undefined;
      settleAll([...waiting.values(), ...parked.splice(0)], failed('the database is closed'));
      waiting.clear();
      await teardown(current, true);
    },
  };
}
