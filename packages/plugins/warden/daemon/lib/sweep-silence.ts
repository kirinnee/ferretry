/**
 * THE SILENCE WATCH (design: machine › Case 6, case 14): `sweep-watch.ts` says when a RUNNING sweep makes no progress. This says the
 * two things it cannot: no sweep runs at all (a dead timer, an arm that rejected, a chain that never began), and every sweep fails.
 * Like the watch it only REPORTS: nothing is cancelled, replaced or restarted, and the owner restarts the daemon if it stays.
 *
 * - SILENT: armed, and no sweep has ended within the cadence plus two minutes (counted from the arm, so a slow boot counts).
 * - FAILING: three sweeps in a row ended in failure.
 *
 * Each is ONE owner notice under its own standing key, with the watch's discipline: a short write timeout, a failed or late write is
 * said again at the next look (it counts as "maybe raised"), the notice closes only once a sweep has completed successfully
 * afterwards, nothing is written once disarmed, and a daemon starts as "maybe raised" so the first good sweep closes what the last run
 * left. Neither is raised while the DAEMON is late (its machine hold reads `delay`, or its loop was blocked 30 s since the last look):
 * a late daemon is not a silent Warden, and the status says so instead.
 */
import type { MachineAgendaPort } from './machine-notices.ts';
import { SWEEP_NOTICE_TIMEOUT_MS, SWEEP_QUIET_MS, type SweepPulse } from './sweep-watch.ts';
import { instantFromEpochMs, type Instant } from '@ferretry/std';
import { pacificClockOf } from './time.ts';

export const SWEEP_SILENT_REF = 'warden:sweep-silent';
export const SWEEP_FAILING_REF = 'warden:sweep-failing';

/** Silence counts from the cadence plus this. */
const SWEEP_SILENT_GRACE_MS = 2 * 60_000;
/** The slowest cadence the settings allow: used when the real one cannot be read. */
const SWEEP_SLOWEST_CADENCE_MS = 15 * 60_000;
/** This many sweeps in a row that ended in failure are "failing". */
const SWEEP_FAILING_RUNS = 3;
/** The loop being blocked this long between two looks means the daemon is late, not Warden. */
export const SWEEP_DAEMON_LATE_MS = 30_000;

type SelfWatchState = 'ok' | 'quiet' | 'silent' | 'failing' | 'overloaded';

/** What the status and the doctor read: the state, since when, and one plain sentence (never pane text, a path or a secret). */
export interface SelfWatchRead {
  /** Whether the sweep loop was armed at all; before it, there is nothing to judge. */
  readonly armed: boolean;
  readonly state: SelfWatchState;
  readonly since?: Instant;
  readonly sentence?: string;
}

export interface SweepSilencePorts {
  pulse: Pick<
    SweepPulse,
    'quietMs' | 'finished' | 'idleMs' | 'isArmed' | 'cadenceMs' | 'failedInARow' | 'failingForMs'
  >;
  notices: MachineAgendaPort;
  /** The interval the settings give, for a loop that never got to arm its timer. */
  configuredCadenceMs(): Promise<number>;
  /** How long the loop has been unable to run anything since the daemon started (`kernel.loop.blockedMs()`); 0 when unknown. */
  blockedMs(): number;
  /** Whether the machine's own hold says the daemon is late (`machineHold().reason === 'delay'`). */
  holdIsDelay(): boolean;
  /** Whether the feature is still armed: asked right before every notice write. */
  armed(): boolean;
  nowMs(): number;
  after(ms: number, action: () => void): () => void;
  journal(type: string, data: Readonly<Record<string, string | number | boolean>>): void;
}

const minutes = (ms: number): number => Math.max(1, Math.round(ms / 60_000));

/** One standing notice's memory: see `SweepWatch` for why it is shaped so. */
interface Standing {
  readonly ref: string;
  readonly kind: 'sweep_silent' | 'sweep_failing';
  raisedAfter: number | undefined;
  standing: boolean;
  generation: number;
}

export class SweepSilence {
  private readonly silent: Standing;
  private readonly failing: Standing;
  private lastBlockedMs: number;
  private late = false;

  constructor(private readonly ports: SweepSilencePorts) {
    const finished = ports.pulse.finished();
    this.silent = {
      ref: SWEEP_SILENT_REF,
      kind: 'sweep_silent',
      raisedAfter: finished,
      standing: false,
      generation: 0,
    };
    this.failing = {
      ref: SWEEP_FAILING_REF,
      kind: 'sweep_failing',
      raisedAfter: finished,
      standing: false,
      generation: 0,
    };
    this.lastBlockedMs = ports.blockedMs();
  }

  async look(): Promise<void> {
    if (!this.ports.armed()) return;
    // The daemon is late when its hold says so or its loop was blocked since the last look; one more look is given after it recovers,
    // because a timer that was due during the block has not had its turn yet.
    const blocked = this.ports.blockedMs();
    const lateNow = this.ports.holdIsDelay() || blocked - this.lastBlockedMs >= SWEEP_DAEMON_LATE_MS;
    const carried = this.late;
    this.lastBlockedMs = blocked;
    this.late = lateNow;
    const finished = this.ports.pulse.finished();
    await this.closeIfDone(this.silent, finished);
    await this.closeIfDone(this.failing, finished);
    if (lateNow || carried) return;
    const silentMs = await this.silentMs();
    if (silentMs !== undefined && !this.silent.standing) await this.raiseSilent(finished, silentMs);
    if (this.ports.pulse.failedInARow() >= SWEEP_FAILING_RUNS && !this.failing.standing)
      await this.raiseFailing(finished);
  }

  /** What the status and the doctor say now. Total: a cadence that cannot be read is the slowest one. */
  async read(): Promise<SelfWatchRead> {
    const { pulse } = this.ports;
    if (!pulse.isArmed()) return { armed: false, state: 'ok' };
    const ago = (ms: number): Instant => instantFromEpochMs(this.ports.nowMs() - ms);
    const clock = (ms: number): string => pacificClockOf(this.ports.nowMs() - ms);
    const quietMs = pulse.quietMs();
    const silentMs = await this.silentMs();
    const failing = pulse.failedInARow() >= SWEEP_FAILING_RUNS;
    const cause: { state: 'quiet' | 'silent' | 'failing'; forMs: number; sentence: string } | undefined =
      quietMs !== undefined && quietMs >= SWEEP_QUIET_MS
        ? {
            state: 'quiet',
            forMs: quietMs,
            sentence: `Warden's sweep has made no progress for ${minutes(quietMs)} min since ${clock(quietMs)}; restart the daemon if it stays.`,
          }
        : silentMs !== undefined
          ? {
              state: 'silent',
              forMs: silentMs,
              sentence: `No Warden sweep has finished for ${minutes(silentMs)} min since ${clock(silentMs)}; restart the daemon if it stays.`,
            }
          : failing
            ? {
                state: 'failing',
                forMs: pulse.failingForMs(),
                sentence: `The last ${pulse.failedInARow()} Warden sweeps all failed, since ${clock(pulse.failingForMs())}; restart the daemon if it stays.`,
              }
            : undefined;
    if (cause === undefined) return { armed: true, state: 'ok' };
    if (this.late)
      return {
        armed: true,
        state: 'overloaded',
        since: ago(cause.forMs),
        sentence: 'Warden is late because the daemon is overloaded; it should catch up by itself.',
      };
    return { armed: true, state: cause.state, since: ago(cause.forMs), sentence: cause.sentence };
  }

  /** How long Warden has been silent, when it is past the cadence plus the grace; `undefined` when it is not silent. */
  private async silentMs(): Promise<number | undefined> {
    const idle = this.ports.pulse.idleMs();
    if (idle === undefined) return undefined;
    const cadence = await this.cadence();
    return idle > cadence + SWEEP_SILENT_GRACE_MS ? idle : undefined;
  }

  /** The interval the timer was armed with, else the one the settings give, else the slowest allowed. */
  private async cadence(): Promise<number> {
    const armedWith = this.ports.pulse.cadenceMs();
    if (armedWith !== undefined) return armedWith;
    try {
      return await this.ports.configuredCadenceMs();
    } catch {
      return SWEEP_SLOWEST_CADENCE_MS;
    }
  }

  private async raiseSilent(finished: number, silentMs: number): Promise<void> {
    const since = pacificClockOf(this.ports.nowMs() - silentMs);
    const cadence = await this.cadence();
    await this.raise(
      this.silent,
      finished,
      {
        title: 'Warden has stopped sweeping',
        subject: `No Warden sweep has finished for ${minutes(silentMs)} min since ${since}; restart the daemon if it stays.`,
        why: `A Warden sweep is due every ${minutes(cadence)} min and none has finished since ${since}. A silent Warden is reported, not restarted: nothing was cancelled or replaced.`,
        howToResolve:
          'Restart the daemon if it stays silent. This closes by itself once a later sweep completes successfully.',
        notice: true,
      },
      { silentMs },
    );
  }

  private async raiseFailing(finished: number): Promise<void> {
    const runs = this.ports.pulse.failedInARow();
    const since = pacificClockOf(this.ports.nowMs() - this.ports.pulse.failingForMs());
    await this.raise(
      this.failing,
      finished,
      {
        title: 'Warden sweeps keep failing',
        subject: `The last ${runs} Warden sweeps all failed, since ${since}; restart the daemon if it stays.`,
        why: `Every Warden sweep since ${since} ended in an error, so nothing is looking after the fleet. The error is in the daemon log.`,
        howToResolve:
          'Restart the daemon if it stays failing. This closes by itself once a later sweep completes successfully.',
        notice: true,
      },
      { runs },
    );
  }

  private async raise(
    notice: Standing,
    finished: number,
    request: Parameters<MachineAgendaPort['raiseOrUpdate']>[1],
    data: Readonly<Record<string, number>>,
  ): Promise<void> {
    notice.generation += 1;
    notice.raisedAfter = finished;
    const raised = await this.write(async () => {
      await this.ports.notices.raiseOrUpdate(notice.ref, request, [notice.ref]);
    });
    if (raised) {
      notice.standing = true;
      this.ports.journal(`warden.${notice.kind}_raised`, data);
    } else this.ports.journal(`warden.${notice.kind}_raise_failed`, {});
  }

  private async closeIfDone(notice: Standing, finished: number): Promise<void> {
    if (notice.raisedAfter === undefined || finished <= notice.raisedAfter) return;
    const generation = notice.generation;
    const closed = await this.write(async () => {
      await this.ports.notices.resolve(notice.ref, 'A sweep completed.');
      // A resolve that finishes late may have closed a notice raised after it began: that one is said again at the next look.
      if (generation !== notice.generation) notice.standing = false;
    });
    if (!closed) {
      this.ports.journal(`warden.${notice.kind}_close_failed`, {});
      return;
    }
    if (generation === notice.generation) {
      notice.raisedAfter = undefined;
      notice.standing = false;
      this.ports.journal(`warden.${notice.kind}_closed`, {});
    }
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
