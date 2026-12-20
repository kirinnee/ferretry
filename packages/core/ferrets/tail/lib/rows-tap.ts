/**
 * A ROWS TAP reads one ferret's conversation out of the database its harness keeps, and hands the rows that changed to that
 * ferret's tail as `protocol` input. It is the file tap's sibling and answers the same questions (`poke`, `follow`, `drain`,
 * `state`, `settled`, `stop`), so the host picks one by what the harness's tail file says it is. It names no harness: the plugin's
 * `RowsHalf` says which cursor position to read from and turns raw rows into its own events.
 *
 *   - THE LOOK IS CHEAP, THE READ IS NOT: once a second the tap asks the source for the database's `data_version` (it moves on
 *     every commit by another connection; one call, no transaction). The two selects run only when it moved, while the
 *     translator keeps a message open (a part can become final through its message's row, with no change of its own), when this is
 *     the first read, and as a safety every {@link SAFETY_MS}.
 *   - One pass at a time, and at most one more waiting: a burst of pokes is one more read, never a queue.
 *   - A read that ends truncated (the poll's row cap) goes on at once from what was delivered.
 *   - A DATABASE THAT WAS REPLACED, or a `follow` to another session, starts the translator's cursor afresh (an empty cursor): the
 *     old position says nothing about the new rows, and the log keeps the first content of every id.
 *   - Every failure is a STATE, never a throw: `missing` (no file yet), `waiting` (busy, timed out, or the reader is down: it
 *     tries again), `stuck` (the translator refused, or the file cannot be read as the schema says).
 */
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { type Result, milliseconds } from '@ferretry/std';
import type { TailRuntime } from '../../daemon/lib/tail/runtime.ts';
import type { RowsHalf } from '../../contract/index.ts';
import type { PollRead, PollRequest } from '../../daemon/lib/tail-rows/read.ts';
import type { RowsFailure } from '../../daemon/lib/tail-rows/serve.ts';
import { EMPTY_READER, decodeReader, encodeReader } from './rows-state.ts';
import type { Tap } from './taps.ts';

/** One ferret's database, as the tap sees it. The worker behind it owns the connection, the deadline and the reopening. */
export interface RowsSource {
  /** `PRAGMA data_version`: moves whenever another connection commits. */
  version(): Promise<Result<number, RowsFailure>>;
  poll(request: PollRequest): Promise<Result<Extract<PollRead, { ok: true }>, RowsFailure>>;
  /** Lets go of the file (at detach, at a ferret's end and before its home is deleted). Resolves when it is released. */
  close(): Promise<void>;
}

export interface RowsTapDeps {
  /** The source named by the roster: opaque to the tap, handed to `open`. */
  readonly target: string;
  readonly open: (target: string) => RowsSource;
  /** What the plugin contributes: where to read from, and its own events from raw rows. */
  readonly half: Pick<RowsHalf, 'plan' | 'events'>;
  readonly session: (target: string) => string;
  readonly runtime: Pick<TailRuntime<never>, 'ingest' | 'cursor' | 'reader'>;
  readonly clock: Pick<Clock, 'after' | 'nowMs'>;
  readonly onIngest: () => void;
}

/** How often the tap looks at `data_version`. */
export const LOOK_MS = 1_000;
/** A full read at least this often, whatever `data_version` said (it costs two selects). */
export const SAFETY_MS = 30_000;
export const OVERLAP_MS = 5_000;
/** The newest rows of the overlap window read again, per table. */
export const OVERLAP_ROWS = 2_000;
export const PAGE_ROWS = 500;
/** Rows taken going forward, per table, in one poll (two tables: at most twice this a poll). */
export const CAP_ROWS = 10_000;
/** A pass that keeps getting truncated answers still ends: this many reads in one pass at most. */
const MAX_READS_PER_PASS = 8;

/** What a rows tap is told it follows: the session first (it never holds a newline), then the database's file. */
export const rowsTarget = (file: string, session: string): string => `${session}\n${file}`;
export const rowsSession = (target: string): string => target.slice(0, target.indexOf('\n'));
export const rowsFile = (target: string): string => target.slice(target.indexOf('\n') + 1);

type TapState = ReturnType<Tap['state']>;

const stateOf = (failure: RowsFailure): TapState =>
  failure === 'missing' ? 'missing' : failure === 'unreadable' ? 'stuck' : 'waiting';

export function createRowsTap(deps: RowsTapDeps): Tap {
  let target = deps.target;
  let source = deps.open(target);
  let state: TapState = 'idle';
  let running: Promise<void> | undefined;
  let again = false;
  let stopped = false;
  /** The `data_version` the last successful read was taken at; `undefined` before the first one. */
  let readAt: number | undefined;
  let readAtMs = -Infinity;
  /** The next ingest starts the translator afresh (a replaced database, another session). */
  let fresh = false;
  let cancel: Cancel | undefined;

  /** A database that cannot be read for good is said in the log, once per incident (a busy one is not an incident). */
  const reportLost = async (): Promise<void> => {
    const held = decodeReader(deps.runtime.reader('protocol'));
    if (held.open) return;
    // A new incident has a number of its own, saved with the marker: the gap row's id carries it, so this is a second row and
    // not the first one's id again, and a restarted tap that finds the incident open says nothing more.
    const incident = held.incident + 1;
    const said = await deps.runtime.ingest({
      input: {
        source: 'protocol',
        events: [],
        lost: { why: 'source-unreadable' },
        incident,
        reader: encodeReader({ ...held, incident, open: true }),
      },
    });
    if (said.ok) deps.onIngest();
  };

  /** Every failure is a state; a replaced database starts the translator afresh; an unreadable one is also said in the log. */
  const fail = async (error: RowsFailure): Promise<void> => {
    if (error === 'replaced') {
      fresh = true;
      readAt = undefined;
    }
    state = stateOf(error);
    if (error === 'unreadable') await reportLost();
  };

  const read = async (version: number): Promise<'done' | 'more' | 'failed'> => {
    const cursor = deps.runtime.cursor('protocol');
    const plan = deps.half.plan(fresh ? undefined : cursor);
    // Where the forward read goes on from is the tap's own state, saved with the ingest and never inside the translator's cursor.
    const held = decodeReader(deps.runtime.reader('protocol'));
    // A fresh read starts from the first row, but the number of incidents only goes up.
    const reader = fresh ? { ...EMPTY_READER, incident: held.incident } : held;
    const polled = await source.poll({
      session: deps.session(target),
      scan: reader.scan,
      overlapMs: OVERLAP_MS,
      overlapRows: OVERLAP_ROWS,
      openMessages: plan.openMessages,
      pageRows: PAGE_ROWS,
      capRows: CAP_ROWS,
    });
    if (!polled.ok) {
      await fail(polled.error);
      return 'failed';
    }
    const events = deps.half.events(polled.value.rows);
    const ingested = await deps.runtime.ingest({
      // The position moves only with an ingest the tail took: a failed one leaves it where it was, and the same rows come again.
      input: {
        source: 'protocol',
        events: events as readonly never[],
        reader: encodeReader({ ...reader, scan: polled.value.scan, open: false }),
      },
      ...(fresh ? { cursor: '' } : {}),
    });
    if (!ingested.ok) {
      state = ingested.error.kind === 'translator' ? 'stuck' : 'waiting';
      return 'failed';
    }
    fresh = false;
    readAt = version;
    readAtMs = deps.clock.nowMs();
    state = 'idle';
    deps.onIngest();
    return polled.value.truncated ? 'more' : 'done';
  };

  const look = async (): Promise<void> => {
    // A read that stopped at the cap left rows behind: the next read is due whatever the version says.
    let more = false;
    for (let reads = 0; reads < MAX_READS_PER_PASS && !stopped; ) {
      const version = await source.version();
      if (!version.ok) {
        await fail(version.error);
        return;
      }
      const plan = deps.half.plan(fresh ? undefined : deps.runtime.cursor('protocol'));
      const due =
        more ||
        readAt === undefined ||
        version.value !== readAt ||
        plan.openMessages.length > 0 ||
        deps.clock.nowMs() - readAtMs >= SAFETY_MS;
      if (!due) {
        state = 'idle';
        return;
      }
      reads += 1;
      const result = await read(version.value);
      if (result !== 'more') return;
      more = true;
    }
  };

  const schedule = (): void => {
    cancel?.();
    cancel = undefined;
    if (stopped) return;
    cancel = deps.clock.after(milliseconds(LOOK_MS), () => poke());
  };

  const pass = async (): Promise<void> => {
    do {
      again = false;
      try {
        await look();
      } catch {
        // The source never throws by contract; a bug in it is a state, not the end of the host.
        state = 'waiting';
      }
    } while (again && !stopped);
    schedule();
  };

  function poke(): void {
    if (stopped) return;
    if (running !== undefined) {
      again = true;
      return;
    }
    running = pass().finally(() => {
      running = undefined;
    });
  }

  schedule();

  return {
    poke,
    follow: async next => {
      if (next === target) return true;
      // The old session's last rows first, then the new one from its start.
      await running;
      const drained = await drain();
      cancel?.();
      await source.close();
      target = next;
      source = deps.open(next);
      fresh = true;
      readAt = undefined;
      state = 'idle';
      poke();
      return drained;
    },
    drain,
    state: () => state,
    settled: async () => {
      while (running !== undefined) await running;
    },
    stop: () => {
      stopped = true;
      cancel?.();
      cancel = undefined;
      void running?.finally(() => source.close());
      if (running === undefined) void source.close();
    },
  };

  /** Reads to the end of what the database holds now; true only when the read was whole. */
  async function drain(): Promise<boolean> {
    await running;
    for (let reads = 0; reads < MAX_READS_PER_PASS; reads += 1) {
      const version = await source.version().catch(() => undefined);
      if (version === undefined) return false;
      if (!version.ok) {
        await fail(version.error);
        return version.error === 'missing';
      }
      const result = await read(version.value);
      if (result === 'failed') return false;
      if (result === 'done') return true;
    }
    return false;
  }
}
