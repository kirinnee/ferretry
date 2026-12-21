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
 *   - WHERE THE READ GOES ON FROM is the tap's own saved state (`rows-state.ts`), apart from the translator's cursor: an exact
 *     `(time, key…)` position per table, the object (device and inode) and the session it was taken on, and an incident number.
 *     A database that is another object now, or another session than the saved one, is ONE gap row (`source-rotated`) that clears the
 *     cursor and the position together, and the new source is read from its first row. A `follow` to another session is the same
 *     start without a row when the old one was drained whole; when it was not, a gap row is committed first, or the old source is kept.
 *   - A tap that is stopped is not settled until its source has let go of the file.
 *   - Every failure is a STATE, never a throw: `missing` (no file yet), `waiting` (busy, timed out, or the reader is down: it
 *     tries again), `stuck` (the translator refused, or the file cannot be read as the schema says).
 */
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { type Result, milliseconds } from '@ferretry/std';
import type { TailRuntime } from '../../daemon/lib/tail/runtime.ts';
import type { RowsHalf } from '../../contract/index.ts';
import type { PollRead, PollRequest } from '../../daemon/lib/tail-rows/read.ts';
import type { RowsFailure } from '../../daemon/lib/tail-rows/serve.ts';
import {
  EMPTY_READER,
  type IncidentMark,
  type ReaderState,
  decodeReader,
  encodeReader,
  fitReader,
  nextIncident,
  opaque,
  savedSession,
} from './rows-state.ts';
import type { Tap } from './taps.ts';

/** One ferret's database, as the tap sees it. The worker behind it owns the connection, the deadline and the reopening. */
export interface RowsSource {
  /** `PRAGMA data_version`: moves whenever another connection commits. */
  version(): Promise<Result<number, RowsFailure>>;
  /**
   * One poll. `expect` is the object the position being used was taken on (the proved device and inode): a name that now means
   * another one answers `replaced` and nothing is read. The answer names the object it was read from.
   */
  poll(
    request: PollRequest,
    expect: string | undefined,
  ): Promise<Result<Extract<PollRead, { ok: true }> & { readonly identity: string }, RowsFailure>>;
  /**
   * Lets go of the file (at detach, at a ferret's end and before its home is deleted). Resolves `true` when the thread that held the
   * connection has said so (its own ack, or its exit seen), `false` when that could not be known: the file may still be held.
   */
  close(): Promise<boolean>;
}

export interface RowsTapDeps {
  /** The source named by the roster: opaque to the tap, handed to `open`. */
  readonly target: string;
  readonly open: (target: string) => RowsSource;
  /** What the plugin contributes: where to read from, and its own events from raw rows. */
  readonly half: Pick<RowsHalf, 'plan' | 'events'>;
  readonly session: (target: string) => string;
  readonly runtime: Pick<TailRuntime<never>, 'ingest' | 'cursor' | 'reader' | 'incidents'>;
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
  /** The close at stop: the tap is not settled until the source has let go of the file. */
  let closing: Promise<void> | undefined;
  /** A close that could not say the file was let go (its thread did not answer and was not seen to end): the file may still be held. */
  let unreleased = false;
  /** A switch to another source is being made: nothing else reads, so no look overtakes the drain or the gap row. */
  let parked = false;
  /**
   * The skip whose gap row is already in the log (the position it started from and the one it goes to): the batch that follows it
   * may be refused and come again, and the same skip is then NOT said a second time (a second row would be a second incident).
   */
  let skipSaid: string | undefined;

  /** The highest incident the runtime has taken for this source: 0, 0 before any. */
  const mark = (): IncidentMark => deps.runtime.incidents('protocol') ?? { epoch: 0, incident: 0 };
  /**
   * The state the checkpoint holds. A reader string with NO incident mark beside it was written by an earlier build, which kept none:
   * nothing in it (an incident number least of all, which a repeated clock can reuse) can be built on, so it is UNRECOGNISED and the
   * next incident is a NEW EPOCH with a gap id of its own. 5.0 keeps no compatibility, so that is the whole of the handling.
   */
  const savedReader = (): ReaderState => {
    const text = deps.runtime.reader('protocol');
    if (text === undefined || deps.runtime.incidents('protocol') !== undefined) return decodeReader(text);
    // The mark is gone, the string is not: whatever number and epoch it still names is something a new incident must be ABOVE (a
    // second rotation at the same clock would otherwise land on the id of the first, which the log keeps as the only one).
    const named = decodeReader(text);
    return {
      scan: {},
      incident: named.incident,
      ...(named.epoch === undefined ? {} : { epoch: named.epoch }),
      unrecognised: true,
      unmarked: true,
    };
  };

  /**
   * One gap row for a new incident, with the number of its own the id carries, saved with the marker: a second row and not the first
   * one's id again. `open` keeps the incident open (a look that fails again says nothing more) until a read works.
   */
  const sayLost = async (open: string | undefined): Promise<boolean> => {
    const held = savedReader();
    const next = nextIncident(held, mark(), deps.clock.nowMs());
    const said = await deps.runtime.ingest({
      input: {
        source: 'protocol',
        events: [],
        lost: { why: 'source-unreadable' },
        incident: next.incident,
        ...(next.epoch === 0 ? {} : { epoch: next.epoch }),
        reader: encodeReader({ ...held, ...next, open }),
      },
    });
    if (said.ok) deps.onIngest();
    return said.ok;
  };

  /** A database that cannot be read for good is said in the log, once per incident (a busy one is not an incident). */
  const reportLost = async (): Promise<void> => {
    // The marker is the opaque id of the target: a path is never saved, and any length of target fits.
    const mine = opaque(target);
    const held = savedReader();
    if (held.open === mine) return;
    // A checkpoint this reader cannot read is rotated, never kept: the gap row is the rotation's, the translator's cursor is cleared
    // with it, and the incident stays open, so the next good read starts from the source's first row and not from an old cursor.
    if (held.unrecognised === true) await rotate(mine);
    else await sayLost(mine);
  };

  /**
   * A database that is not the one the position was taken on (another object, or another session): ONE gap row, `source-rotated`,
   * clears the translator's cursor and the position in the same step and gives the incident its number; the next read is the NEW
   * source from its first row. Without the row being taken nothing is cleared, and the next look says it again.
   */
  const rotate = async (open?: string): Promise<boolean> => {
    const held = savedReader();
    const next = nextIncident(held, mark(), deps.clock.nowMs());
    const said = await deps.runtime.ingest({
      input: {
        source: 'protocol',
        events: [],
        lost: { why: 'source-unreadable' },
        incident: next.incident,
        ...(next.epoch === 0 ? {} : { epoch: next.epoch }),
        reader: encodeReader({ scan: {}, ...next, open, session: savedSession(deps.session(target)) }),
      },
      cursor: '',
    });
    if (!said.ok) return false;
    readAt = undefined;
    deps.onIngest();
    return true;
  };

  /** Every failure is a state; a replaced database is rotated; an unreadable one is also said in the log. True when a rotation was taken. */
  const fail = async (error: RowsFailure): Promise<boolean> => {
    state = stateOf(error);
    if (error === 'unreadable') await reportLost();
    return error === 'replaced' && (await rotate());
  };

  const read = async (version: number): Promise<'done' | 'more' | 'failed' | 'rotated'> => {
    const cursor = deps.runtime.cursor('protocol');
    const plan = deps.half.plan(fresh ? undefined : cursor);
    // Where the forward read goes on from is the tap's own state, saved with the ingest and never inside the translator's cursor.
    const held = savedReader();
    // A fresh read starts from the first row, but the number of incidents only goes up.
    let reader = fresh
      ? { ...EMPTY_READER, incident: held.incident, ...(held.epoch === undefined ? {} : { epoch: held.epoch }) }
      : held;
    const session = deps.session(target);
    // A saved state this reader cannot read is no empty one: it is a rotation (one gap row, a read from the source's first row), and a
    // position that belongs to another session is no position of this one.
    if (
      held.unmarked === true ||
      (!fresh && (held.unrecognised === true || (held.session !== undefined && held.session !== savedSession(session))))
    ) {
      if (await rotate()) return 'rotated';
      state = 'waiting';
      return 'failed';
    }
    const polled = await source.poll(
      {
        session,
        scan: reader.scan,
        overlapMs: OVERLAP_MS,
        overlapRows: OVERLAP_ROWS,
        openMessages: plan.openMessages,
        pageRows: PAGE_ROWS,
        capRows: CAP_ROWS,
      },
      // The position belongs to the object it was taken on: a name that means another one now is not read from it.
      reader.db,
    );
    if (!polled.ok) return (await fail(polled.error)) ? 'rotated' : 'failed';
    // Rows the poll had to step over (it stopped at the cap with no position it could save past them): said in the log BEFORE the
    // position that skips them is saved, so a skip is never silent, and a gap that cannot be said leaves the position where it was.
    // The SERIALIZED state is what the runtime bounds, so a pair of positions that each pass the per-key rules can still be too much
    // together: the larger one then goes to the time of its row alone, which is a skip like any other and is said the same way.
    const fitted = fitReader({
      ...reader,
      scan: polled.value.scan,
      db: polled.value.identity,
      session: savedSession(session),
    });
    const skipped = polled.value.skipped === true || fitted.shrunk;
    const skipKey = JSON.stringify([reader.scan, polled.value.scan, fitted.state.scan]);
    if (skipped && skipSaid !== skipKey) {
      if (!(await sayLost(held.open))) {
        state = 'waiting';
        return 'failed';
      }
      skipSaid = skipKey;
    }
    if (skipped) {
      // The gap row took the next incident number: the state saved with the rows keeps it, and the number never goes back.
      const said = savedReader();
      reader = { ...reader, incident: said.incident, ...(said.epoch === undefined ? {} : { epoch: said.epoch }) };
    }
    const events = deps.half.events(polled.value.rows);
    const ingested = await deps.runtime.ingest({
      // The position moves only with an ingest the tail took: a failed one leaves it where it was, and the same rows come again.
      input: {
        source: 'protocol',
        events: events as readonly never[],
        // The read that ends an incident is saved before it is acknowledged: a restart must not bring the marker back, or the
        // next failure would be taken for the old one and say nothing.
        // It is decided by what was SAVED, not by what this read starts from: a fresh read after a switch starts from nothing and still
        // clears the marker the old target left.
        ...(held.open === undefined ? {} : { durable: true as const }),
        reader: encodeReader({
          ...reader,
          scan: fitted.state.scan,
          open: undefined,
          db: polled.value.identity,
          session: savedSession(session),
        }),
      },
      ...(fresh ? { cursor: '' } : {}),
    });
    if (!ingested.ok) {
      state = ingested.error.kind === 'translator' ? 'stuck' : 'waiting';
      return 'failed';
    }
    fresh = false;
    skipSaid = undefined;
    readAt = version;
    readAtMs = deps.clock.nowMs();
    state = 'idle';
    deps.onIngest();
    return polled.value.truncated ? 'more' : 'done';
  };

  const look = async (): Promise<void> => {
    // A read that stopped at the cap left rows behind: the next read is due whatever the version says.
    let more = false;
    // A source that turned out to be another one is rotated once a look, and its first read follows at once.
    let rotated = false;
    for (let reads = 0; reads < MAX_READS_PER_PASS && !stopped; ) {
      const version = await source.version();
      if (!version.ok) {
        // Once rotated this look, a source that still answers `replaced` waits for the next one.
        if (rotated) {
          state = stateOf(version.error);
          return;
        }
        if (!(await fail(version.error))) return;
        rotated = true;
        continue;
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
      if (result === 'rotated' && !rotated) {
        rotated = true;
        continue;
      }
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
    if (stopped || parked) return;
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
      // Nothing else reads while the switch is made, and the timer is let go until it is over.
      parked = true;
      cancel?.();
      cancel = undefined;
      let switched = false;
      try {
        // The old session's last rows first. The old source is kept until its drain was whole OR a gap row says it was not (a
        // source already reported unreadable has said so): a log that does not answer keeps the old source, and the switch is refused.
        await running;
        const drained = await drain();
        if (!drained && savedReader().open !== opaque(target) && !(await sayLost(undefined))) {
          state = 'waiting';
          return false;
        }
        if (!(await source.close().catch(() => false))) unreleased = true;
        target = next;
        source = deps.open(next);
        fresh = true;
        readAt = undefined;
        state = 'idle';
        switched = true;
        return true;
      } finally {
        parked = false;
        if (switched) poke();
        else schedule();
      }
    },
    drain,
    // Another reader takes this session over: what the database still holds is read first. A drain that was not whole is said in the
    // log (one gap row, never silence) before the old reader is let go; a log that does not take the row keeps the old reader.
    retire: async () => {
      if (stopped) return false;
      if (await drain()) return !stopped;
      if (stopped) return false;
      return decodeReader(deps.runtime.reader('protocol')).open === opaque(target) || (await sayLost(undefined));
    },
    state: () => state,
    unreleased: () => unreleased,
    // Settled means the looks are over AND the file is let go (a close that failed is still a close).
    settled: async () => {
      while (running !== undefined) await running;
      await closing;
    },
    stop: () => {
      stopped = true;
      cancel?.();
      cancel = undefined;
      const last = source;
      closing = (running ?? Promise.resolve())
        .then(() => last.close())
        .then(released => {
          if (!released) unreleased = true;
        })
        .catch(() => {
          unreleased = true;
        });
    },
  };

  /** Reads to the end of what the database holds now; true only when the read was whole. */
  async function drain(): Promise<boolean> {
    await running;
    for (let reads = 0; reads < MAX_READS_PER_PASS; reads += 1) {
      const version = await source.version().catch(() => undefined);
      if (version === undefined) return false;
      if (!version.ok) {
        // A database that is not there is not a drained one: whatever it still held is a gap, never "nothing more".
        if (await fail(version.error)) continue;
        return false;
      }
      const result = await read(version.value);
      if (result === 'failed') return false;
      if (result === 'done') return true;
    }
    return false;
  }
}
