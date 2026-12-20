/**
 * THE MAIN THREAD'S END of the rows reader: one worker thread serves every ferret's database, and this posts a request and
 * waits for its answer, never opening a database or running a statement itself.
 *
 *   - THE PATH IS PROVED HERE, on the main thread, by the Tail host's own file reader (the kernel's descriptor walk: inside a harness
 *     home, no link at any level), before every request. It answers which object the name means (\`identity\`), which the worker only
 *     compares to know the file was replaced. What stays open is a gap between that proof and SQLite's open by path (declared in the PR).
 *   - Every request has a deadline ({@link ROWS_DEADLINE_MS}): a miss answers \`timeout\` and the tap tries again at its next look.
 *     A statement already inside SQLite cannot be interrupted, and the thread answers IN ORDER, so the OLDEST unanswered request that
 *     misses its deadline is the one that hangs the thread: that ferret is LEFT OUT for {@link HOLD_FIRST_MS}, doubling each time it
 *     happens again up to {@link HOLD_MAX_MS} (one reply forgives it), the thread is ended, and the requests of the others that were
 *     waiting behind it are posted again to a fresh thread. One bad database costs the others one deadline, once, and not a hang every
 *     second. A request that misses while an older one is still waiting is only late: nobody is blamed.
 *   - A thread that exits (a crash included) answers everything it held \`timeout\` (the outcome is unknown) and the next request starts
 *     another. The tap's one-second look is the backoff.
 *   - At most {@link MAX_IN_FLIGHT} requests wait at once; one more answers \`busy\` at once.
 *   - The thread starts with the FIRST request and ends with {@link RowsClient.stop}: a machine with no OpenCode ferret never starts one.
 *   - Each \`source\` has a key of its own, so closing one ferret's source lets go of its file and no other.
 */
import type { Clock, WorkerHandle, WorkersPort } from '@ferretry/kernel/contract';
import { type Result, err, milliseconds, ok } from '@ferretry/std';
import type { RowsDescriptor } from '../../contract/index.ts';
import type { PollRead, PollRequest } from '../../daemon/lib/tail-rows/read.ts';
import type { RowsFailure, RowsReply } from '../../daemon/lib/tail-rows/serve.ts';
import type { RowsSource } from './rows-tap.ts';
import type { TranscriptFiles } from './taps.ts';

export const ROWS_DEADLINE_MS = 2_000;
export const MAX_IN_FLIGHT = 32;
export const HOLD_FIRST_MS = 30_000;
export const HOLD_MAX_MS = 600_000;

/** Reading from the end of the file with no byte asked for: the fence walk proves the path and names the object, nothing is read. */
const PROVE_AT = Number.MAX_SAFE_INTEGER;

export interface RowsClientDeps {
  readonly workers: Pick<WorkersPort, 'start'>;
  /** The worker program (`daemon/workers/tail-rows.worker.ts`). */
  readonly url: URL;
  /** The Tail host's own file reader: it fences the path and names the object (`identity`). */
  readonly files: Pick<TranscriptFiles, 'read'>;
  readonly clock: Pick<Clock, 'after' | 'nowMs'>;
  /** Told when the thread was ended or restarted, once each (a sentence for the host's log). */
  readonly warn?: (sentence: string) => void;
}

export interface RowsClient {
  /** One ferret's database: `file` is the database, `descriptor` says which tables. */
  source(file: string, descriptor: RowsDescriptor): RowsSource;
  /** Ends the thread; every waiting request answers `timeout`. */
  stop(): Promise<void>;
}

/** What is posted, before its id and key: a request without them. */
type Posted =
  | { readonly op: 'version'; readonly file: string; readonly identity: string }
  | {
      readonly op: 'poll';
      readonly file: string;
      readonly identity: string;
      readonly descriptor: RowsDescriptor;
      readonly request: PollRequest;
    }
  | { readonly op: 'close' };

interface Waiting {
  readonly key: string;
  readonly payload: Posted;
  readonly resolve: (reply: RowsReply | undefined) => void;
  cancel: () => void;
}

export function createRowsClient(deps: RowsClientDeps): RowsClient {
  let worker: WorkerHandle | undefined;
  let hear: (() => void)[] = [];
  /** In the order they were posted: the thread answers in this order. */
  const waiting = new Map<number, Waiting>();
  /** Ferrets left out until a time, and how long the next leave is. */
  const held = new Map<string, { until: number; next: number }>();
  let next = 0;
  let keys = 0;
  let stopped = false;

  const finish = (id: number, reply: RowsReply | undefined): void => {
    const entry = waiting.get(id);
    if (entry === undefined) return;
    waiting.delete(id);
    entry.cancel();
    entry.resolve(reply);
  };

  const answerAll = (): void => {
    for (const id of [...waiting.keys()]) finish(id, undefined);
  };

  const unhook = (): void => {
    for (const off of hear) off();
    hear = [];
  };

  const running = (): WorkerHandle => {
    if (worker !== undefined) return worker;
    const started = deps.workers.start(deps.url, { name: 'tail-rows' });
    worker = started;
    hear = [
      started.onMessage(message => {
        const reply = message as RowsReply;
        const entry = waiting.get(reply.id);
        if (entry === undefined) return;
        // A reply forgives: this ferret's database answered.
        held.delete(entry.key);
        finish(reply.id, reply);
      }),
      started.onExit(exit => {
        if (worker !== started) return;
        worker = undefined;
        unhook();
        answerAll();
        deps.warn?.(
          `the Tail host's database reader ended (${exit.reason ?? `code ${exit.code}`}); it starts again with the next look`,
        );
      }),
    ];
    return started;
  };

  const post = (id: number, entry: Waiting): void => {
    running().post({ ...entry.payload, id, key: entry.key });
  };

  /** The thread is stuck inside one request: end it, and post again what waited behind it to a fresh thread. */
  const restart = async (culprit: string): Promise<void> => {
    const old = worker;
    worker = undefined;
    unhook();
    deps.warn?.(
      `the Tail host's database reader did not answer for ${culprit}; it was ended, that ferret is left out for a while, and the others are read again`,
    );
    for (const [id, entry] of [...waiting]) {
      // A fresh deadline on the fresh thread: the others were not slow, they waited behind one that was.
      entry.cancel();
      entry.cancel = deps.clock.after(milliseconds(ROWS_DEADLINE_MS), () => missed(id));
      try {
        post(id, entry);
      } catch {
        finish(id, undefined);
      }
    }
    await old?.terminate().catch(() => undefined);
  };

  function missed(id: number): void {
    const entry = waiting.get(id);
    if (entry === undefined) return;
    // The thread answers in order and every request has the same deadline, so the one that misses is always the oldest still waiting:
    // the thread is stuck inside it.
    finish(id, undefined);
    const before = held.get(entry.key)?.next ?? HOLD_FIRST_MS;
    held.set(entry.key, { until: deps.clock.nowMs() + before, next: Math.min(before * 2, HOLD_MAX_MS) });
    void restart(entry.key);
  }

  const call = (key: string, payload: Posted): Promise<RowsReply | undefined> => {
    if (stopped) return Promise.resolve(undefined);
    const hold = held.get(key);
    if (hold !== undefined && deps.clock.nowMs() < hold.until) return Promise.resolve(undefined);
    if (waiting.size >= MAX_IN_FLIGHT) return Promise.resolve({ id: -1, ok: false, error: 'busy' });
    next += 1;
    const id = next;
    return new Promise(resolve => {
      const entry: Waiting = {
        key,
        payload,
        resolve,
        cancel: deps.clock.after(milliseconds(ROWS_DEADLINE_MS), () => missed(id)),
      };
      waiting.set(id, entry);
      try {
        post(id, entry);
      } catch {
        finish(id, undefined);
        worker = undefined;
        unhook();
        deps.warn?.("the Tail host's database reader could not be started");
      }
    });
  };

  const failure = (reply: RowsReply | undefined): RowsFailure =>
    reply === undefined ? 'timeout' : reply.ok ? 'unreadable' : reply.error;

  return {
    source: (file, descriptor) => {
      keys += 1;
      const key = String(keys);
      /** The fence walk: the object the name means now, or why it is not read. */
      const proved = async (): Promise<Result<string, RowsFailure>> => {
        const seen = await deps.files.read(file, PROVE_AT, 0).catch(() => undefined);
        return seen?.ok === true ? ok(seen.value.identity) : err(seen?.error ?? 'unreadable');
      };
      return {
        version: async (): Promise<Result<number, RowsFailure>> => {
          const identity = await proved();
          if (!identity.ok) return err(identity.error);
          const reply = await call(key, { op: 'version', file, identity: identity.value });
          return reply?.ok === true && typeof reply.value === 'number' ? ok(reply.value) : err(failure(reply));
        },
        poll: async (request: PollRequest): Promise<Result<Extract<PollRead, { ok: true }>, RowsFailure>> => {
          const identity = await proved();
          if (!identity.ok) return err(identity.error);
          const reply = await call(key, { op: 'poll', file, identity: identity.value, descriptor, request });
          return reply?.ok === true && typeof reply.value === 'object' && reply.value !== null
            ? ok(reply.value)
            : err(failure(reply));
        },
        close: async () => {
          held.delete(key);
          if (worker === undefined) return;
          await call(key, { op: 'close' });
        },
      };
    },
    stop: async () => {
      stopped = true;
      const old = worker;
      worker = undefined;
      unhook();
      answerAll();
      await old?.terminate().catch(() => undefined);
    },
  };
}
