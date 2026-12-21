/**
 * THE WATCH (design: machine › Case 6): the daemon only WATCHES Warden's sweep and says so when it is stuck. It never cancels,
 * replaces or restarts a sweep: a hung Warden is REPORTED, not restarted, and the owner restarts the daemon if it stays.
 *
 * Progress is a completed step: a page or a ferret the sweep finished with ({@link SweepPulse.step}), or an intentional wait it
 * announced first ({@link SweepPulse.wait}: the revive wave gap). A step that began and never ended is not progress. A sweep with
 * no progress for five minutes is ONE owner notice under a standing key, raised again at the next look if the write failed or took
 * too long (it then counts as "maybe raised" and is raised again while the sweep stays quiet), and closed only once a sweep has
 * completed successfully afterwards. A daemon starts as "maybe raised" too, so the first sweep that completes resolves a notice the
 * last run may have left.
 */
import type { MachineAgendaPort } from './machine-notices.ts';
import { pacificClockOf } from './time.ts';

/** No completed step for this long, in a sweep that is running, is "no progress". */
export const SWEEP_QUIET_MS = 5 * 60_000;

/** How long one notice write may hold a look: a slow agenda never holds the watch. */
export const SWEEP_NOTICE_TIMEOUT_MS = 5_000;

export const SWEEP_STUCK_REF = 'warden:sweep-stuck';

/** What the sweep's own code reports, and what the watch reads, on a monotonic clock. */
export class SweepPulse {
  private sweeping = false;
  private lastStepMs: number;
  private waitUntilMs = 0;
  private completed = 0;
  /** When the sweep loop was armed, and the interval its timer was armed with (read-only beats for the silence watch). */
  private armedAt: number | undefined;
  private armedEvery: number | undefined;
  private lastEndedAt: number | undefined;
  private failures = 0;
  private firstFailureAt = 0;

  constructor(private readonly monotonicMs: () => number) {
    this.lastStepMs = monotonicMs();
  }

  /** A sweep starts. */
  begin(): void {
    this.sweeping = true;
    this.lastStepMs = this.monotonicMs();
    this.waitUntilMs = 0;
  }

  /** A sweep ends; only one that ended without failing counts as a finished sweep. */
  end(succeeded: boolean): void {
    const now = this.monotonicMs();
    this.sweeping = false;
    this.lastEndedAt = now;
    if (succeeded) {
      this.completed += 1;
      this.failures = 0;
      return;
    }
    if (this.failures === 0) this.firstFailureAt = now;
    this.failures += 1;
  }

  /** The sweep loop was armed (asked once; a second ask changes nothing): the silence clock starts here, so a slow boot counts. */
  armed(): void {
    this.armedAt ??= this.monotonicMs();
  }

  /** The interval the sweep timer was really armed with. */
  armedWith(intervalMs: number): void {
    this.armedEvery = intervalMs;
  }

  /** Whether the loop was armed. */
  isArmed(): boolean {
    return this.armedAt !== undefined;
  }

  /** The interval the timer was armed with; `undefined` when it never got that far. */
  cadenceMs(): number | undefined {
    return this.armedEvery;
  }

  /** How long since the loop was armed or the last sweep ended, when armed and no sweep is running; else `undefined`. */
  idleMs(): number | undefined {
    if (this.armedAt === undefined || this.sweeping) return undefined;
    return Math.max(0, this.monotonicMs() - Math.max(this.armedAt, this.lastEndedAt ?? 0));
  }

  /** How many sweeps in a row ended in failure. */
  failedInARow(): number {
    return this.failures;
  }

  /** How long the failures in a row have gone on, from the first of them. */
  failingForMs(): number {
    return this.failures === 0 ? 0 : Math.max(0, this.monotonicMs() - this.firstFailureAt);
  }

  /** A step completed. */
  step(): void {
    this.lastStepMs = this.monotonicMs();
  }

  /** An intentional wait of `ms` is about to begin: the sweep is quiet on purpose until it is over. */
  // read-scoped: none — records a timer deadline; it reads and shows no text
  wait(ms: number): void {
    this.waitUntilMs = Math.max(this.waitUntilMs, this.monotonicMs() + ms);
  }

  /** How long the running sweep has gone without progress; `undefined` when no sweep is running. */
  quietMs(): number | undefined {
    if (!this.sweeping) return undefined;
    return Math.max(0, this.monotonicMs() - Math.max(this.lastStepMs, this.waitUntilMs));
  }

  /** Sweeps that have completed successfully since the daemon started. */
  finished(): number {
    return this.completed;
  }

  /** `work`, with a step reported when it SETTLES (never when it starts). */
  completing<A extends unknown[], R>(work: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
    return async (...args) => {
      try {
        return await work(...args);
      } finally {
        this.step();
      }
    };
  }

  /**
   * The same object, with a step reported when each of its functions SETTLES (never when it starts). Objects it holds are wrapped as
   * they are read; a wrapped function keeps its own `this`. Nothing is refused, cancelled or replaced.
   */
  stepping<T extends object>(target: T): T {
    return new Proxy(target, {
      get: (object, key) => {
        const member: unknown = Reflect.get(object, key, object);
        if (typeof member === 'function') {
          return (...args: unknown[]) => {
            const result: unknown = (member as (...given: unknown[]) => unknown).apply(object, args);
            return result instanceof Promise ? result.finally(() => this.step()) : result;
          };
        }
        return typeof member === 'object' && member !== null && isPlain(member) ? this.stepping(member) : member;
      },
    });
  }
}

/** An object whose members are looked at through the wrapper: not an array, a collection, a promise or a date. */
const isPlain = (value: object): boolean =>
  !Array.isArray(value) &&
  !(value instanceof Map) &&
  !(value instanceof Set) &&
  !(value instanceof Promise) &&
  !(value instanceof Date);

export interface SweepWatchPorts {
  pulse: Pick<SweepPulse, 'quietMs' | 'finished'>;
  notices: MachineAgendaPort;
  /** Whether the feature is still armed: asked right before every notice write, so nothing is written once disarming starts. */
  armed(): boolean;
  nowMs(): number;
  after(ms: number, action: () => void): () => void;
  journal(type: string, data: Readonly<Record<string, string | number | boolean>>): void;
}

export class SweepWatch {
  /**
   * How many sweeps had finished when the notice MAY have been raised: the daemon starts with it set (a notice left by the last run may
   * stand, and only a sweep can say it is over), and every raise attempt sets it BEFORE it writes, whether the write then lands, fails
   * or is late. The first sweep that completes after it resolves the notice.
   */
  private raisedAfter: number | undefined;
  /** Whether a raise is KNOWN to have landed; false keeps the watch raising while the sweep stays quiet. */
  private standing = false;
  /** Counts raise attempts, so a resolve that outlives its own look can tell a notice was raised after it began. */
  private raiseGeneration = 0;

  constructor(private readonly ports: SweepWatchPorts) {
    this.raisedAfter = ports.pulse.finished();
  }

  async look(): Promise<void> {
    if (!this.ports.armed()) return;
    const finished = this.ports.pulse.finished();
    if (this.raisedAfter !== undefined && finished > this.raisedAfter) {
      const generation = this.raiseGeneration;
      const closed = await this.write(async () => {
        await this.ports.notices.resolve(SWEEP_STUCK_REF, 'A sweep completed.');
        // A resolve that finishes late may have closed a notice raised after it began: that one is said again at the next look.
        if (generation !== this.raiseGeneration) this.standing = false;
      });
      if (!closed) {
        this.ports.journal('warden.sweep_stuck_close_failed', {});
        return;
      }
      if (generation === this.raiseGeneration) {
        this.raisedAfter = undefined;
        this.standing = false;
        this.ports.journal('warden.sweep_stuck_closed', {});
      }
    }
    if (this.standing) return;
    const quietMs = this.ports.pulse.quietMs();
    if (quietMs === undefined || quietMs < SWEEP_QUIET_MS) return;
    const since = pacificClockOf(this.ports.nowMs() - quietMs);
    const minutes = SWEEP_QUIET_MS / 60_000;
    this.raiseGeneration += 1;
    this.raisedAfter = finished;
    const raised = await this.write(async () => {
      await this.ports.notices.raiseOrUpdate(
        SWEEP_STUCK_REF,
        {
          title: 'Warden has made no progress',
          subject: `Warden has made no progress for ${minutes} min since ${since}; restart the daemon if it stays.`,
          why: `A Warden sweep has not finished a single step for ${minutes} minutes. A hung Warden is reported, not restarted: nothing was cancelled or replaced.`,
          howToResolve:
            'Restart the daemon if it stays stuck. This closes by itself once a later sweep completes successfully.',
          notice: true,
        },
        [SWEEP_STUCK_REF],
      );
      // The raise LANDED, maybe long after its look gave up: a healthy sweep may have resolved the key in between and forgotten the
      // marker, which would leave this notice open for good. The marker is put back to what it was when the raise began, so the
      // next look sees a sweep finished since and resolves the key again.
      this.raisedAfter ??= finished;
    });
    if (raised) {
      this.standing = true;
      this.ports.journal('warden.sweep_stuck_raised', { quietMs });
    } else this.ports.journal('warden.sweep_stuck_raise_failed', {});
  }

  /** One notice write: asked armed right before it, and given a short time. A write that fails or is late is tried again at the next look. */
  private async write(work: () => Promise<void>): Promise<boolean> {
    if (!this.ports.armed()) return false;
    let cancel: (() => void) | undefined;
    const late = new Promise<false>(resolve => {
      cancel = this.ports.after(SWEEP_NOTICE_TIMEOUT_MS, () => resolve(false));
    });
    const done = work().then(
      () => true as const,
      () => false as const,
    );
    try {
      return await Promise.race([done, late]);
    } finally {
      cancel?.();
    }
  }
}
