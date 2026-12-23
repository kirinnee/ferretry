/**
 * THE SILENCE WATCH (design: machine › Case 6, case 14): `sweep-watch.ts` says when a RUNNING sweep makes no progress. This says the
 * two things it cannot: no sweep runs at all (a dead timer, an arm that rejected, a chain that never began), and every sweep fails.
 * Like the watch it only REPORTS: nothing is cancelled, replaced or restarted, and the owner restarts the daemon if it stays.
 *
 * - SILENT: armed, and no sweep has ended within the cadence plus two minutes (counted from the arm, so a slow boot counts).
 * - FAILING: three sweeps in a row ended in failure.
 *
 * Each is ONE owner notice under its own ref, kept by a LEVEL-TRIGGERED RECONCILE rather than by remembered edges: every look works out
 * what each ref should be from the facts as they are now (a fault → raised; healthy after a good sweep → resolved) and writes toward it
 * when the last CONFIRMED outcome differs or is unknown. A write that failed or timed out is unknown, so the next look writes again; no
 * flag stands for ever. Three rules keep that from racing:
 *
 * - ONE WRITE AT A TIME PER REF: a look never starts a write for a ref whose previous write has not settled (even past its timeout); it
 *   skips that ref. Nothing is superseded, so a late write can never land after a newer one.
 * - OVERLOAD ONCE PER LOOK: the daemon's late-ness is read when the look starts and again right before every raise, against the same
 *   blocked-time baseline, so both refs see a jump. A late daemon is not a silent Warden: nothing is raised (a close still is).
 * - NO SUPPRESSION BY DURABLE MEMBERSHIP: a raise names the episode it belongs to as its member, so a stale listed-members record from
 *   an earlier episode can never hide the next one.
 *
 * A raise that SETTLES is judged again at that moment, however late it is: if the watch is disarmed by then, or the daemon is late
 * (the same test a look uses, read again), or a good sweep ended since the raise began, the raise is TAKEN BACK at once (the one write
 * allowed after a disarm, and never a raise), and the ref's outcome is unknown so the next idle look reconciles it.
 * Nothing new is raised once disarmed; a write already in flight is left to settle, and the next arm starts again from "unknown".
 */
import type { MachineAgendaPort, MachineRaise } from './machine-notices.ts';
import { SWEEP_NOTICE_TIMEOUT_MS, SWEEP_QUIET_MS, type SweepPulse } from './sweep-watch.ts';
import { instantFromEpochMs, type Instant, zonedWords } from '@ferretry/std';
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

/** An instant the owner reads: Pacific, with the day (`Wed, Dec 23, 8:30 AM PST`). */
const sinceWords = (ms: number): string => zonedWords(ms, 'America/Los_Angeles', true);

/** What one ref should say while its cause holds. */
interface Fault {
  readonly request: MachineRaise;
  readonly data: Readonly<Record<string, number>>;
}

/** One ref's bookkeeping: the last CONFIRMED outcome (`undefined` = unknown) and the one write that may be in flight. */
interface Notice {
  readonly ref: string;
  readonly kind: 'sweep_silent' | 'sweep_failing';
  confirmed: 'raised' | 'resolved' | undefined;
  inflight: Promise<unknown> | undefined;
  /** The sweeps that had finished when the cause was last seen (or at boot): a close needs a good sweep after it. */
  faultMark: number;
  /** Names the current run of looks that saw the cause; the raise's member, so no earlier record can hide it. */
  episode: string | undefined;
}

/** What one look knows about the daemon being late. */
interface Look {
  /** The blocked time at the previous look: the baseline every check of this look measures against. */
  readonly base: number;
  /** The look before this one found the daemon late: one more look is given after it recovers. */
  readonly carried: boolean;
  /** This look found the daemon late (at its start, or at any later check). */
  late: boolean;
  /** The look has ended: a write that settles later measures against where it ended. */
  done: boolean;
}

export class SweepSilence {
  private readonly silent: Notice;
  private readonly failing: Notice;
  private lastBlockedMs: number;
  private late = false;
  private episodes = 0;

  constructor(private readonly ports: SweepSilencePorts) {
    const notice = (ref: string, kind: Notice['kind']): Notice => ({
      ref,
      kind,
      confirmed: undefined,
      inflight: undefined,
      faultMark: ports.pulse.finished(),
      episode: undefined,
    });
    this.silent = notice(SWEEP_SILENT_REF, 'sweep_silent');
    this.failing = notice(SWEEP_FAILING_REF, 'sweep_failing');
    this.lastBlockedMs = ports.blockedMs();
  }

  async look(): Promise<void> {
    if (!this.ports.armed()) return;
    const look: Look = { base: this.lastBlockedMs, carried: this.late, late: false, done: false };
    this.overloaded(look);
    const cadence = await this.cadence();
    await this.reconcile(this.silent, look, () => this.silentFault(cadence));
    await this.reconcile(this.failing, look, () => this.failingFault());
    // A delay that began during the last write is found here, and the next look measures from where this one ended.
    this.overloaded(look);
    this.late = look.late;
    this.lastBlockedMs = this.ports.blockedMs();
    look.done = true;
  }

  /**
   * Whether the daemon is late: its hold says so, or its loop was blocked 30 s since the previous look, or the previous look found it
   * late. Asked at the start of a look AND again right before every raise, always against the same baseline; a later check never
   * hides what an earlier one found.
   */
  private overloaded(look: Look): boolean {
    if (this.ports.holdIsDelay() || this.ports.blockedMs() - look.base >= SWEEP_DAEMON_LATE_MS) look.late = true;
    return look.late || look.carried;
  }

  /** Brings one ref toward what the facts say now; skips it while its previous write is still unsettled. */
  private async reconcile(notice: Notice, look: Look, faultNow: () => Fault | undefined): Promise<void> {
    const finished = this.ports.pulse.finished();
    const fault = faultNow();
    if (fault === undefined) {
      notice.episode = undefined;
      if (finished > notice.faultMark && notice.confirmed !== 'resolved')
        await this.change(notice, 'resolved', async () => {
          await this.ports.notices.resolve(notice.ref, 'A check completed.');
        });
      return;
    }
    notice.faultMark = finished;
    if (notice.episode === undefined) {
      this.episodes += 1;
      notice.episode = `${this.ports.nowMs()}-${this.episodes}`;
    }
    const member = notice.episode;
    if (notice.confirmed === 'raised' || this.overloaded(look)) return;
    const began = finished;
    const raised = await this.change(
      notice,
      'raised',
      async () => {
        await this.ports.notices.raiseOrUpdate(notice.ref, fault.request, [member]);
      },
      () => this.staleRaise(look, began),
    );
    if (raised) this.ports.journal(`warden.${notice.kind}_raised`, fault.data);
  }

  /** Whether a raise that has just settled should not stand: disarmed, the daemon late right now, or a good sweep ended since it began. */
  private staleRaise(look: Look, began: number): boolean {
    if (!this.ports.armed() || this.ports.pulse.finished() > began) return true;
    // A look that has ended measures from where it ended, and what the previous look found stays found.
    return this.overloaded(
      look.done ? { base: this.lastBlockedMs, carried: this.late, late: false, done: true } : look,
    );
  }

  /** The one write allowed after a disarm: the raise that just landed is closed again. A refusal is left for the next idle look. */
  private async takeBack(notice: Notice): Promise<void> {
    try {
      await this.ports.notices.resolve(notice.ref, 'Taken back: the watch no longer stands behind it.');
      this.ports.journal(`warden.${notice.kind}_taken_back`, {});
    } catch {
      this.ports.journal(`warden.${notice.kind}_take_back_failed`, {});
    }
  }

  /**
   * ONE write toward `target`, when the ref's chain is idle and the feature is armed. It records what it CONFIRMED when it settles,
   * however late that is, and a refusal makes the outcome unknown again. Gives the look at most a short time; a write still running
   * after that keeps the chain busy, so the ref is skipped until it settles. `true` when it was confirmed within the time.
   */
  private async change(
    notice: Notice,
    target: 'raised' | 'resolved',
    work: () => Promise<void>,
    staleAtSettle?: () => boolean,
  ): Promise<boolean> {
    if (notice.inflight !== undefined || !this.ports.armed()) return false;
    const settled = work()
      .then(
        async () => {
          // Unknown until judged; a take-back leaves it unknown so the next idle look reconciles it.
          notice.confirmed = undefined;
          if (staleAtSettle?.() === true) {
            await this.takeBack(notice);
            return false;
          }
          notice.confirmed = target;
          return true;
        },
        () => {
          notice.confirmed = undefined;
          return false;
        },
      )
      .finally(() => {
        notice.inflight = undefined;
      });
    notice.inflight = settled;
    let cancel: (() => void) | undefined;
    const late = new Promise<false>(resolve => {
      cancel = this.ports.after(SWEEP_NOTICE_TIMEOUT_MS, () => resolve(false));
    });
    const confirmed = await Promise.race([settled, late]).finally(() => cancel?.());
    if (!confirmed) this.ports.journal(`warden.${notice.kind}_${target === 'raised' ? 'raise' : 'close'}_failed`, {});
    else if (target === 'resolved') this.ports.journal(`warden.${notice.kind}_closed`, {});
    return confirmed;
  }

  private silentFault(cadence: number): Fault | undefined {
    const silentMs = this.silentFor(cadence);
    if (silentMs === undefined) return undefined;
    const since = sinceWords(this.ports.nowMs() - silentMs);
    return {
      request: {
        title: 'Warden has gone quiet',
        subject: `No Warden check has finished for ${minutes(silentMs)} min, since ${since}.`,
        why: `Warden has not finished a check in ${minutes(silentMs)} min. Restart Ferretry if it stays quiet.`,
        context: `A check is due every ${minutes(cadence)} min.\nNothing was cancelled or replaced: a quiet Warden is reported, not restarted.`,
        howToResolve: 'Restart Ferretry if it stays quiet. This closes by itself once a later check finishes.',
        notice: true,
      },
      data: { silentMs },
    };
  }

  private failingFault(): Fault | undefined {
    const runs = this.ports.pulse.failedInARow();
    if (runs < SWEEP_FAILING_RUNS) return undefined;
    const since = sinceWords(this.ports.nowMs() - this.ports.pulse.failingForMs());
    return {
      request: {
        title: 'Warden keeps hitting an error',
        subject: `The last ${runs} Warden checks all failed, since ${since}.`,
        why: `Warden's last ${runs} checks all failed. Restart Ferretry if it goes on.`,
        context: 'Nothing is looking after the fleet while this lasts.\nThe error is in the Ferretry log.',
        howToResolve: 'Restart Ferretry if it stays failing. This closes by itself once a later check completes.',
        notice: true,
      },
      data: { runs },
    };
  }

  /** How long Warden has been silent, when it is past the cadence plus the grace; `undefined` when it is not silent. */
  private silentFor(cadence: number): number | undefined {
    const idle = this.ports.pulse.idleMs();
    return idle !== undefined && idle > cadence + SWEEP_SILENT_GRACE_MS ? idle : undefined;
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

  /** What the status and the doctor say now. Total: a cadence that cannot be read is the slowest one. */
  async read(): Promise<SelfWatchRead> {
    const { pulse } = this.ports;
    if (!pulse.isArmed()) return { armed: false, state: 'ok' };
    const ago = (ms: number): Instant => instantFromEpochMs(this.ports.nowMs() - ms);
    const clock = (ms: number): string => pacificClockOf(this.ports.nowMs() - ms);
    const quietMs = pulse.quietMs();
    const silentMs = this.silentFor(await this.cadence());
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
}
