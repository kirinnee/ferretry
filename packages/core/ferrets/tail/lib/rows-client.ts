/**
 * THE MAIN THREAD'S END of the rows reader: one worker thread serves every ferret's database, and this posts a request and
 * waits for its answer, never opening a database or running a statement itself.
 *
 *   - THE PATH IS PROVED HERE, on the main thread, by the Tail host's own file reader (the kernel's descriptor walk: inside a harness
 *     home, no link at any level), before every request. It answers which object the name means (\`identity\`), which the worker only
 *     compares to know the file was replaced. What stays open is a gap between that proof and SQLite's open by path (declared in the PR).
 *   - Every request has TWO deadlines of {@link ROWS_DEADLINE_MS}, one after the other. The PROOF's starts at the call: a walk that never
 *     answers (a FIFO planted at the path, a stuck mount) is a miss that only leaves that ferret out for a while; nothing is running on the
 *     thread for it. The WORKER's starts when the request is posted, so a slow proof is never taken for a slow thread. A miss answers
 *     `timeout` and the tap tries again at its next look. A request posted again to a fresh thread proves its path again first.
 *     A statement already inside SQLite cannot be interrupted, and the thread answers IN ORDER, so the first post to miss its worker
 *     deadline is the oldest one waiting: that ferret is LEFT OUT for {@link HOLD_FIRST_MS}, doubling each time it
 *     happens again up to {@link HOLD_MAX_MS} (one reply forgives it), the thread is ended, and the requests of the others that were
 *     waiting behind it are posted again to a fresh thread. One bad database costs the others one deadline, once, and not a hang every
 *     second.
 *   - A thread that exits (a crash included) answers everything it held \`timeout\` (the outcome is unknown) and the next request starts
 *     another. The tap's one-second look is the backoff.
 *   - At most {@link MAX_IN_FLIGHT} requests wait at once; one more answers \`busy\` at once. A close has room of its own and no leave.
 *   - A CLOSE IS SETTLED ONLY BY THE THREAD THAT HOLDS THE CONNECTION: every thread a read of a source was posted to may hold one, so
 *     the close is acknowledged by that thread itself, or settled by that thread's exit being seen (a replaced thread is ended, and its
 *     files are let go only when it has ended). A fresh thread's ack says nothing about what the old one still owns: so a close that was
 *     queued behind a stalled request is BOUND to the thread it was posted to, is never posted again to a replacement when that thread
 *     is ended, and answers nothing then; only the original's exit settles it. A thread whose exit is seen is forgotten. When neither
 *     happens inside one deadline the answer is `false`: the connection may still be held, and the detach is reported incomplete.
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
  /** How many sources a thread may still hold a connection for (a leak check: it is empty when nothing is open). */
  tracked(): number;
}

/** What is posted, before its id and key: a request without them. */
type Posted =
  | { readonly op: 'version'; readonly file: string; readonly identity: string; readonly generation?: string }
  | {
      readonly op: 'poll';
      readonly file: string;
      readonly identity: string;
      readonly generation?: string;
      readonly descriptor: RowsDescriptor;
      readonly request: PollRequest;
    }
  | { readonly op: 'close' };

/** What the fence walk proved: the object (device and inode) and, where the host reports a creation time, which generation of it. */
interface Proof {
  readonly identity: string;
  readonly generation?: string;
}

/** The one string the tap saves and compares: the generation is part of it, so a database recreated under the same inode is another. */
const objectOf = (proof: Proof): string =>
  proof.generation === undefined ? proof.identity : `${proof.identity}#${proof.generation}`;

/** One worker thread, and whether it has been SEEN to end: only then has it let go of every database it opened. */
interface Thread {
  readonly handle: WorkerHandle;
  ended: boolean;
  /** Resolves when the thread's exit was observed. */
  readonly ends: Promise<void>;
  readonly end: () => void;
  off: (() => void)[];
}

interface Waiting {
  readonly key: string;
  /** The fence walk: the object the name means NOW. Made for every post, and again for every post again. */
  readonly prove: (() => Promise<Result<Proof, RowsFailure>>) | undefined;
  /** The request for that object. */
  readonly build: (proof: Proof) => Posted;
  readonly resolve: (reply: RowsReply | undefined) => void;
  cancel: () => void;
  /** The thread it was posted to; an answer from any other is stale. */
  thread: Thread | undefined;
  /** A request that is only meaningful to ONE thread (a close: the connection is that thread's). It is never posted to another. */
  readonly pinned: Thread | undefined;
  /** Where it stands in the thread's order once posted; `undefined` while its proof is still being made. */
  order: number | undefined;
  /** A close: it is never left out when it misses its deadline (close() already cleared the key's hold, and a stale one would outlive it). */
  readonly urgent: boolean;
}

export function createRowsClient(deps: RowsClientDeps): RowsClient {
  let worker: Thread | undefined;
  /** The threads that may hold each source's connection: every thread a read of it was posted to, until each is released. */
  const holders = new Map<string, Set<Thread>>();
  /** In the order they were posted: the thread answers in this order. */
  const waiting = new Map<number, Waiting>();
  /** Ferrets left out until a time, and how long the next leave is. */
  const held = new Map<string, { until: number; next: number }>();
  let next = 0;
  let posts = 0;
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

  const running = (): Thread => {
    if (worker !== undefined) return worker;
    const handle = deps.workers.start(deps.url, { name: 'tail-rows' });
    let end = (): void => undefined;
    const ends = new Promise<void>(resolve => {
      end = resolve;
    });
    const started: Thread = { handle, ended: false, ends, end, off: [] };
    worker = started;
    started.off = [
      handle.onMessage(message => {
        const reply = message as RowsReply;
        const entry = waiting.get(reply.id);
        // Only the thread a request was posted to answers it: a thread that was replaced says nothing for the new one.
        if (entry === undefined || entry.thread !== started) return;
        // A reply forgives: this ferret's database answered.
        held.delete(entry.key);
        finish(reply.id, reply);
      }),
      handle.onExit(exit => {
        // The exit of ANY thread is seen: that is when it has let go of the databases it opened, and it holds nothing from now on.
        started.ended = true;
        for (const off of started.off) off();
        started.off = [];
        for (const [key, threads] of holders) {
          threads.delete(started);
          if (threads.size === 0) holders.delete(key);
        }
        // What was bound to it can never be answered by it now (a request posted again would have been moved at the restart).
        for (const [id, entry] of [...waiting])
          if (entry.thread === started && worker !== started) finish(id, undefined);
        started.end();
        if (worker !== started) return;
        worker = undefined;
        answerAll();
        deps.warn?.(
          `the Tail host's database reader ended (${exit.reason ?? `code ${exit.code}`}); it starts again with the next look`,
        );
      }),
    ];
    return started;
  };

  const failed = (id: number, error: RowsFailure): void => finish(id, { id, ok: false, error });

  /** Proves the path, then posts. The deadline (set by the caller) is already running, so a proof that never answers is a miss. */
  const send = (id: number, entry: Waiting): void => {
    entry.order = undefined;
    entry.thread = undefined;
    entry.cancel();
    // The PROOF has a deadline of its own: a walk that never answers is only that ferret's miss.
    entry.cancel = deps.clock.after(milliseconds(ROWS_DEADLINE_MS), () => missed(id));
    const post = (proof: Proof): void => {
      try {
        posts += 1;
        entry.order = posts;
        // The WORKER's deadline starts when the request reaches the thread, never earlier: a slow proof is not a slow thread.
        entry.cancel();
        entry.cancel = deps.clock.after(milliseconds(ROWS_DEADLINE_MS), () => missed(id));
        // A close goes to the thread that holds the connection and to no other.
        const thread = entry.pinned ?? running();
        if (entry.pinned !== undefined && (entry.pinned.ended || entry.pinned !== worker)) {
          finish(id, undefined);
          return;
        }
        const posted = { ...entry.build(proof), id, key: entry.key };
        thread.handle.post(posted);
        entry.thread = thread;
        // Whatever it read for this source, the thread may now hold a connection for it.
        if (posted.op !== 'close') holders.set(entry.key, (holders.get(entry.key) ?? new Set()).add(thread));
      } catch {
        finish(id, undefined);
        worker = undefined;
        deps.warn?.("the Tail host's database reader could not be started");
      }
    };
    // A request that names no file (close) has nothing to prove.
    if (entry.prove === undefined) {
      post({ identity: '' });
      return;
    }
    void entry
      .prove()
      .catch((): Result<Proof, RowsFailure> => err('unreadable'))
      .then(proof => {
        if (waiting.get(id) !== entry) return;
        if (proof.ok) post(proof.value);
        else failed(id, proof.error);
      });
  };

  const leave = (key: string): void => {
    const before = held.get(key)?.next ?? HOLD_FIRST_MS;
    held.set(key, { until: deps.clock.nowMs() + before, next: Math.min(before * 2, HOLD_MAX_MS) });
  };

  /** The thread is stuck inside one request: end it, and post again what waited behind it to a fresh thread. */
  const restart = async (culprit: string): Promise<void> => {
    const old = worker;
    worker = undefined;
    deps.warn?.(
      `the Tail host's database reader did not answer for ${culprit}; it was ended, that ferret is left out for a while, and the others are read again`,
    );
    for (const [id, entry] of [...waiting]) {
      // Not posted yet (its proof is still being made): it never reached the thread, and its deadline stands.
      if (entry.order === undefined) continue;
      // What is bound to the ended thread (a close) is not moved: the replacement never had that connection, so it cannot answer for it.
      if (entry.pinned === old) {
        finish(id, undefined);
        continue;
      }
      // The others were not slow, they waited behind one that was: they start again, with the proof first (the object it meant
      // when the first post was made may be another one now) and fresh deadlines.
      send(id, entry);
    }
    await old?.handle.terminate().catch(() => undefined);
  };

  function missed(id: number): void {
    const entry = waiting.get(id);
    if (entry === undefined) return;
    // Still proving: the proof never answered (a FIFO, a stuck mount). Nothing runs on the thread for it, so nothing is ended;
    // the ferret is only left out, so a hung walk is not started again every second.
    if (entry.order === undefined) {
      finish(id, undefined);
      if (!entry.urgent) leave(entry.key);
      return;
    }
    // The worker deadline runs from the post and the thread answers in post order, so the first post to miss it is the oldest one
    // that is waiting: the thread is stuck inside it, and nobody else is blamed for the time it took before the post.
    finish(id, undefined);
    if (!entry.urgent) leave(entry.key);
    void restart(entry.key);
  }

  const call = (
    key: string,
    prove: Waiting['prove'],
    build: Waiting['build'],
    /** A close: it has room of its own and no leave, because a connection that stays open is one nobody will ever ask about. */
    urgent = false,
    pinned?: Thread,
  ): Promise<RowsReply | undefined> => {
    if (stopped) return Promise.resolve(undefined);
    const hold = held.get(key);
    if (!urgent && hold !== undefined && deps.clock.nowMs() < hold.until) return Promise.resolve(undefined);
    if (!urgent && waiting.size >= MAX_IN_FLIGHT) return Promise.resolve({ id: -1, ok: false, error: 'busy' });
    next += 1;
    const id = next;
    return new Promise(resolve => {
      const entry: Waiting = {
        key,
        prove,
        build,
        resolve,
        thread: undefined,
        pinned,
        urgent,
        order: undefined,
        cancel: () => undefined,
      };
      waiting.set(id, entry);
      send(id, entry);
    });
  };

  /** Whether the thread's exit is seen, waiting one deadline for it: a thread that is stuck cannot be assumed to have let go. */
  const exited = (thread: Thread): Promise<boolean> =>
    thread.ended
      ? Promise.resolve(true)
      : new Promise(resolve => {
          const cancel = deps.clock.after(milliseconds(ROWS_DEADLINE_MS), () => resolve(false));
          void thread.ends.then(() => {
            cancel();
            resolve(true);
          });
        });

  const failure = (reply: RowsReply | undefined): RowsFailure =>
    reply === undefined ? 'timeout' : reply.ok ? 'unreadable' : reply.error;

  return {
    source: (file, descriptor) => {
      keys += 1;
      const key = String(keys);
      /** The fence walk: the object the name means now, or why it is not read. */
      const proved = async (): Promise<Result<Proof, RowsFailure>> => {
        const seen = await deps.files.read(file, PROVE_AT, 0).catch(() => undefined);
        return seen?.ok === true
          ? ok({
              identity: seen.value.identity,
              ...(seen.value.sourceId === undefined ? {} : { generation: seen.value.sourceId }),
            })
          : err(seen?.error ?? 'unreadable');
      };
      return {
        version: async (): Promise<Result<number, RowsFailure>> => {
          const reply = await call(key, proved, proof => ({ op: 'version', file, ...proof }));
          return reply?.ok === true && typeof reply.value === 'number' ? ok(reply.value) : err(failure(reply));
        },
        poll: async (
          request: PollRequest,
          expect: string | undefined,
        ): Promise<Result<Extract<PollRead, { ok: true }> & { readonly identity: string }, RowsFailure>> => {
          // The object the last post was proved on: what the answer was read from (a post again proves again).
          let read = '';
          // Every proof, the first and each made again, is held to the object the caller's position was taken on.
          const same = async (): Promise<Result<Proof, RowsFailure>> => {
            const proof = await proved();
            return proof.ok && expect !== undefined && objectOf(proof.value) !== expect ? err('replaced') : proof;
          };
          const reply = await call(key, same, proof => {
            read = objectOf(proof);
            return { op: 'poll', file, ...proof, descriptor, request };
          });
          return reply?.ok === true && typeof reply.value === 'object' && reply.value !== null
            ? ok({ ...reply.value, identity: read })
            : err(failure(reply));
        },
        close: async (): Promise<boolean> => {
          held.delete(key);
          let released = true;
          for (const thread of [...(holders.get(key) ?? [])]) {
            // Only the thread that holds the connection settles it: its own ack, or its exit seen. The thread that replaced it never
            // had this connection, and its ack would say nothing about the database the old one still owns.
            if (!thread.ended && thread === worker) {
              const reply = await call(key, undefined, () => ({ op: 'close' }), true, thread);
              if (reply?.ok === true) {
                holders.get(key)?.delete(thread);
                continue;
              }
            }
            if (await exited(thread)) holders.get(key)?.delete(thread);
            else released = false;
          }
          if (holders.get(key)?.size === 0) holders.delete(key);
          return released;
        },
      };
    },
    tracked: () => holders.size,
    stop: async () => {
      stopped = true;
      const old = worker;
      worker = undefined;
      answerAll();
      await old?.handle.terminate().catch(() => undefined);
    },
  };
}
