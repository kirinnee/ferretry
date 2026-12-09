import { type Duration, milliseconds } from '@ferretry/std';
import type { Pacer, PacerGrant, PacerRequest, PacerShare, SliceRecord } from '../contract/pacer.ts';

/**
 * THE PACER AND THE SLICE LOG (CORE-2): how much of the daemon's one main thread background work may take, and who held
 * it when something held it too long. Pure: the clock is passed in; the timer, the log line and the loop meter are the
 * host's.
 */

/** A background job's share of the main thread when nobody says otherwise: a fifth. */
const DEFAULT_PACER_SHARE: PacerShare = 0.2;
/** A slice longer than this is logged with who held it (the daemon's budget is no main-thread slice over 100 ms). */
const LONG_SLICE_MS = 100;
/**
 * The most one slice is charged: a run the clock saw take hours (a sleeping laptop, a clock step) buys at most
 * `MAX_CHARGE_MS × (1 / share − 1)` of waiting (40 s at the default share), never a lane frozen for the sleep's length.
 */
export const MAX_CHARGE_MS = 10_000;

/**
 * The Pacer: every background slice is charged, and the next ask is refused until the slice's cost has been paid back
 * so the jobs together hold at most `share` of the thread. A slice of `t` ms buys `t × (1 / share − 1)` ms of waiting,
 * so a 2 s slice at the default share leaves the thread alone for the next 8 s. Route and unattributed slices are
 * logged, never charged: a request is not background work and cannot be asked to wait. `nowMs` is a MONOTONIC clock (the
 * host passes `performance.now`), and one charge is capped at {@link MAX_CHARGE_MS}, so no clock jump freezes a lane.
 */
export function createPacer(options: { readonly nowMs: () => number; readonly share?: PacerShare }): Pacer {
  const share = options.share ?? DEFAULT_PACER_SHARE;
  if (!(share > 0 && share <= 1)) throw new RangeError(`a pacer share is above 0 and at most 1: ${share}`);
  const payback = 1 / share - 1;
  let notBeforeMs = Number.NEGATIVE_INFINITY;
  return {
    ask(_request: PacerRequest): PacerGrant {
      // Never longer than the cap allows: a clock that stepped back since the charge cannot stretch the wait.
      const wait = Math.min(notBeforeMs - options.nowMs(), MAX_CHARGE_MS * payback);
      return wait > 0 ? { run: false, wait: milliseconds(Math.ceil(wait)) } : { run: true };
    },
    done(record: SliceRecord): void {
      if (record.attribution !== 'job') return;
      // The debt starts where the slice ended, so a slice that ran while another was owed does not shorten it.
      const now = options.nowMs();
      const took = Math.min(Math.max(0, record.took as number), MAX_CHARGE_MS);
      notBeforeMs = Math.min(Math.max(notBeforeMs, now) + took * payback, now + MAX_CHARGE_MS * payback);
    },
  };
}

/** What the slice log has counted: deterministic numbers a CI step can gate on (timings are never one). */
interface SliceCounters {
  /** Every slice over {@link LONG_SLICE_MS}, however it was attributed. */
  readonly longSlices: number;
  readonly jobSlices: number;
  readonly routeSlices: number;
  /** Late loop ticks no timed slice accounts for. */
  readonly unattributed: number;
  readonly longestMs: number;
}

export interface SliceLog {
  /**
   * Runs `step` (a job step) and times its synchronous part. Returns what it returns; throws what it throws. A step that
   * answers a promise is IN FLIGHT until the promise settles.
   */
  job<T>(id: string, step: () => T): T;
  /** Runs `prologue` (a route handler's call) and times its synchronous part; in flight until a returned promise settles. */
  route<T>(id: string, prologue: () => T): T;
  /** How many jobs and route handlers are in flight now, however long they have waited. */
  inFlight(): number;
  /**
   * Whether any job or route handler STARTED less than `ageMs` ago and is still in flight: what the loop meter reads to tick
   * fast. A promise open for longer is almost always parked on I/O (a long poll, a watch loop), not using the thread, so it
   * never holds the meter at its fast tick.
   */
  working(ageMs: number): boolean;
  /**
   * One loop tick, `lagMs` late. A long one no timed slice covers is logged `unattributed`, with the work in flight
   * (`during`, read only then) when there is some. Says what it did: `covered` (a timed slice accounts for the tick and
   * has its own line), `unattributed` (a line was written) or `quiet`.
   */
  tick(lagMs: number, during?: () => readonly string[]): 'covered' | 'unattributed' | 'quiet';
  counters(): SliceCounters;
}

/** A slice as the log writes it: an unattributed one also names the work that was in flight, when anything was. */
export type LoggedSlice = SliceRecord & { readonly during?: readonly string[] };

/** The line a long slice writes to the log. */
export function describeSlice(slice: LoggedSlice): string {
  const took = `slice=${Math.round(slice.took as number)}ms`;
  if (slice.attribution === 'route') return `${took} route=${slice.route ?? 'unknown'}`;
  if (slice.attribution === 'job') return `${took} job=${slice.job ?? 'unknown'}`;
  return slice.during === undefined || slice.during.length === 0
    ? `${took} unattributed`
    : `${took} unattributed during=${slice.during.join(',')}`;
}

export function createSliceLog(options: {
  readonly nowMs: () => number;
  /** Told each slice over the threshold, as the log line it writes. */
  readonly onLong?: (line: string, slice: LoggedSlice) => void;
  readonly thresholdMs?: number;
  /** Told at EVERY start (a parked wait must not hide new work), so a slow meter can speed up at once. */
  readonly onBusy?: () => void;
}): SliceLog {
  const threshold = options.thresholdMs ?? LONG_SLICE_MS;
  let longSlices = 0;
  let jobSlices = 0;
  let routeSlices = 0;
  let unattributed = 0;
  let longestMs = 0;
  /** Long timed slices since the last tick: a late tick they account for is not "unattributed". */
  let coveredSinceTick = 0;
  /** Jobs and route handlers in flight: token to the monotonic ms they started. As small as the number of open requests. */
  const open = new Map<number, number>();
  let nextToken = 0;

  const finish = (slice: LoggedSlice): void => {
    const took = slice.took as number;
    if (took < threshold) return;
    longSlices += 1;
    longestMs = Math.max(longestMs, took);
    if (slice.attribution === 'job') jobSlices += 1;
    else if (slice.attribution === 'route') routeSlices += 1;
    else unattributed += 1;
    if (slice.attribution !== 'unattributed') coveredSinceTick += 1;
    options.onLong?.(describeSlice(slice), slice);
  };

  const timed = <T>(slice: Pick<SliceRecord, 'job' | 'route' | 'attribution'>, step: () => T): T => {
    // Counted before the step runs: the meter sees the work from its first line, and a step that throws still leaves.
    const started = options.nowMs();
    const token = nextToken++;
    open.set(token, started);
    options.onBusy?.();
    const left = (): void => void open.delete(token);
    const end = (): void => finish({ ...slice, took: milliseconds(options.nowMs() - started) as Duration });
    let result: T;
    try {
      result = step();
    } catch (error) {
      left();
      throw error;
    } finally {
      end();
    }
    if (typeof (result as PromiseLike<unknown> | undefined)?.then !== 'function') left();
    else (result as PromiseLike<unknown>).then(left, left);
    return result;
  };

  return {
    job: (id, step) => timed({ job: id, attribution: 'job' }, step),
    route: (id, prologue) => timed({ route: id, attribution: 'route' }, prologue),
    tick(lagMs, during) {
      const covered = coveredSinceTick > 0;
      coveredSinceTick = 0;
      if (lagMs < threshold) return 'quiet';
      if (covered) return 'covered';
      finish({ took: milliseconds(lagMs), attribution: 'unattributed', during: during?.() ?? [] });
      return 'unattributed';
    },
    inFlight: () => open.size,
    working(ageMs) {
      const now = options.nowMs();
      for (const at of open.values()) if (now - at < ageMs) return true;
      return false;
    },
    counters: () => ({ longSlices, jobSlices, routeSlices, unattributed, longestMs }),
  };
}
