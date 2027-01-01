/**
 * The liveness monitor: one look at every working ferret per tick, folded into a ledger per ferret, and
 * the reflex step over it.
 *
 * WHAT IT FEEDS. The sweep reads {@link WardenLivenessMonitor.ledger} as the ferret's liveness ledger —
 * so the sus classifiers finally reason over real evidence — and {@link WardenLivenessMonitor.watching}
 * as "this daemon holds a live monitor for it": a working ferret it could not look at recently is the
 * `dead_monitor` it always claimed to be, rather than every ferret at once.
 *
 * WHAT IT DOES ITSELF. Nothing but report. A tick answers which ferrets the reflex would nudge and which
 * it has just confirmed frozen; the composition root nudges only when the owner let the Warden nudge,
 * and a frozen ferret becomes a flag. It never stops, kills or relaunches anything.
 *
 * IN MEMORY ON PURPOSE, as kteam's was: a restarted daemon starts every ferret's clock again rather than
 * judging it on silence it did not observe. A ferret that stops working, finishes or leaves the fleet
 * is forgotten.
 *
 * ═══ UNWATCHED IS COUNTED IN LOOKS, NOT IN WALL-CLOCK TIME ═══
 *
 * A ferret is unwatched after on-time looks in a row (90 s of them: three at a 30 s look, six at 15 s) saw nothing of it — never
 * because time passed. Measured in time, two things that are not a ferret's fault read as one fault per
 * ferret (both seen on 2026-10-29): a starved host, whose ticks ran minutes late, aged EVERY ferret out
 * together and raised fifteen `dead_monitor` flags in one sweep, twice; and a ferret started between
 * two ticks was "not looked at recently" seconds after it was born. A look the host starved, and a tick
 * in which every ferret came back blind, are the monitor's own failure: they count against
 * {@link WardenLivenessMonitor.stalled}, which the sweep reports as ONE daemon fault, never per ferret.
 */

import type { SessionTurnState } from './protocol.ts';
import { ACTIVE_MONITORED } from './detect.ts';
import { compactionOpen, foldPace, graceUntilMs, hungAfterSeconds, type GraceMarks, type PaceTrack } from './checks.ts';
import {
  foldLivenessSample,
  type LivenessSample,
  lookAfterInterrupt,
  type LivenessTrack,
  type ReflexAssessment,
  type ReflexStep,
  paneWorkCounters,
  reflexSettingsFor,
  reflexStep,
  workCountersMoved,
} from './liveness.ts';
import type { LongVerdict } from './long-process.ts';
import type { StuckVerdict } from './stuck-judge.ts';
import { waitingOnOwner } from './sus.ts';
import { drivenMayRun } from './interactive-gate.ts';
import type { InterruptPhase } from './state.ts';
import { growingBlessingMs } from './bless.ts';
import { instantMs } from './time.ts';
import type { WardenLivenessLedger, WardenSessionStatus } from './types.ts';

/** One ferret the monitor may look at. */
export interface LivenessTarget {
  readonly id: string;
  readonly status: WardenSessionStatus;
  readonly turn: number;
  readonly mode: 'auto' | 'interactive';
  /** A declared wait: the ferret said it is parked, so silence is expected. */
  readonly waiting: boolean;
  /** Long work it declared (`fy signal working --for`): not parked, but no nudge or frozen verdict before this instant. */
  readonly workingUntil?: string;
  /** Whose move it is. A ferret whose turn is over waits on its owner: its silence is expected too. */
  readonly turnState?: SessionTurnState;
  readonly nudgeAfterSeconds?: number;
  readonly killAfterSeconds?: number;
  /** The tmux session its pane lives in, when it has one. */
  readonly tmuxSession?: string;
  /** Warden's launch identity captured with this judgment's fleet snapshot. */
  readonly launch?: string;
}

export interface WardenLivenessPorts {
  /** Every ferret this daemon runs, warden sessions excluded. */
  targets(): Promise<readonly LivenessTarget[]>;
  /**
   * One look at a ferret. Total: what could not be read is left undefined. `whole` asks for the whole look (the process tree, the
   * transcript and what the model wrote too) where a cheaper one would do for a ferret nobody waits on: a ferret with an open
   * Escape episode, or one quiet for ninety seconds, is judged on what it read, and a look without the model counts as one that could not
   * read it. Absent or false: the port may take the screen alone.
   */
  sample(target: LivenessTarget, options?: { readonly whole?: boolean }): Promise<LivenessSample>;
  nowMs(): number;
  /** Whether a nudge Mailbox accepted but had only queued has since been DELIVERED (its ledger's fate). Absent: it never is. */
  receipt?(sessionId: string, sendId: string): Promise<boolean>;
  /** A clock that only goes forward and is never set (`performance.now()`): how long a ferret was really watched. Absent: `nowMs`. */
  monotonicMs?(): number;
  /**
   * Why the owner's hands are on a ferret right now (any surface), or `undefined`. A check that cannot be made answers a reason. Absent:
   * nothing is known of holds. Time while it holds is never counted as the ferret's silence.
   */
  ownerHold?(sessionId: string): Promise<string | undefined>;
  /**
   * The model step (S2): one question about a ferret whose signals are mixed, asked before it is nudged. Absent: nothing
   * is asked, and a mixed ferret is judged as today. The answer is {@link StuckVerdict}; it must never throw.
   */
  judge?(target: LivenessTarget, look: JudgeLook): Promise<StuckVerdict>;
  /**
   * When the last internet outage ended (epoch ms): no ferret's silence starts before it, so nothing is due the moment the
   * network returns. Absent, or nothing: silence is measured as before.
   */
  silenceFloor?(): Promise<number | undefined>;
  /** The long-process look (`long-process-service.ts`): what the judge says of the running command now. Absent: no look. */
  longProcess?(
    target: LivenessTarget & { readonly commandSinceMs?: number },
    sample: LivenessSample,
    nowMs: number,
    declared: boolean,
  ): Promise<LongVerdict>;
}

/** What the monitor shows the model step about a quiet ferret. */
interface JudgeLook {
  readonly assessment: ReflexAssessment;
  readonly ledger: WardenLivenessLedger;
  readonly sample: LivenessSample;
  readonly nowMs: number;
}

/** What one tick found worth acting on. */
export interface ReflexEvent {
  readonly sessionId: string;
  readonly kind: 'nudge' | 'frozen';
  readonly assessment: ReflexAssessment;
  readonly launch?: string;
}

/** What the monitor needs to know of a ferret's ladder episode: where it stands, and when Escape was confirmed pressed. */
export interface InterruptWatch {
  readonly phase: InterruptPhase;
  /** Durable episode instants restore a nudge without treating the first sample as progress. */
  readonly at?: string;
  readonly lastActAt?: string;
  readonly nudge?: { readonly at: string; readonly delivery: string; readonly tries: number };
  readonly pressedAt?: string;
  /** Whether the resume words after Escape were DELIVERED: the five quiet minutes are counted only after they were. */
  readonly messaged?: 'delivered' | 'undelivered';
}

/** What the stuck ladder (`stuck-ladder.ts`, steps 3 and 4) is told: a ferret to interrupt, one that did not answer, one that did. */
export interface LadderEvent {
  readonly sessionId: string;
  readonly kind: 'interrupt' | 'unanswered' | 'answered';
  readonly launch?: string;
}

/** Whether an event is the ladder's rather than the reflex's. */
export const isLadderEvent = (event: ReflexEvent | LadderEvent): event is LadderEvent =>
  event.kind === 'interrupt' || event.kind === 'unanswered' || event.kind === 'answered';

/**
 * Whether the ferret said honest long work would keep it quiet, and that time has not run out. It is NOT a park: the
 * ferret keeps its turn and its life-signs keep being folded into the ledger, so the moment `workingUntil` passes the
 * ordinary reflex judges the silence it has really had. An instant that will not parse holds nothing back.
 */
function declaredLongWork(target: LivenessTarget, nowMs: number): boolean {
  if (target.workingUntil === undefined) return false;
  const until = Date.parse(target.workingUntil);
  return Number.isFinite(until) && nowMs < until;
}

/**
 * A look is late enough to discount when it ran this long after it was due, counted from one judging unit after the last
 * look (a gap of two units, 60 s, whatever the look is: a round of many ferrets that takes longer than one look is not late).
 */
const LIVENESS_LAG_MS = 30_000;

/** How long on-time looks in a row may see nothing of a ferret before it counts as unwatched (three looks at 30 s, six at 15 s). */
const MISSED_LOOKS_SECONDS = 90;

/** A ferret whose signals are mixed is asked about (when there is a model to ask) after this long quiet, not only at the nudge. */
const JUDGE_AFTER_QUIET_SECONDS = 120;

/** A ferret quiet for this long is looked at whole at every look, so what it is judged on is no older than one look. */
const WHOLE_LOOK_AFTER_QUIET_SECONDS = 90;

/** An `unsure` answer (or a failed call) is asked again after this long. */
const JUDGE_UNSURE_AGAIN_SECONDS = 300;

/** A `working` answer leaves the ferret alone this many minutes; each repeat doubles it, up to four hours (growingBlessingMs). */
const JUDGE_WORKING_BASE_MINUTES = 15;

/** When no model answers (`unavailable`), the quiet question is not tried again for this long: asking costs a read of the Warden's state. */
const JUDGE_UNAVAILABLE_AGAIN_SECONDS = 300;

/** A step with no frozen verdict: the mark and its count dropped (a driven ferret that is not, or cannot be seen, in a working turn). */
function withoutFrozen<T extends { readonly frozen: boolean; readonly track: LivenessTrack }>(step: T): T {
  if (!step.frozen && step.track.frozenAt === undefined) return step;
  const { frozenAt: _frozen, ...rest } = step.track;
  return { ...step, frozen: false, track: { ...rest, frozenTicks: 0 } };
}

/** How long no look that saw anything may have finished before the monitor itself counts as stalled. */
const STALLED_SECONDS = 300;

export class WardenLivenessMonitor {
  private readonly tracks = new Map<string, LivenessTrack>();
  /** On-time looks in a row that saw nothing of each ferret. Absent: never missed, or not looked at yet. */
  private readonly missedLooks = new Map<string, number>();
  /** When this daemon first looked at each working ferret, this run. */
  private readonly firstLookAt = new Map<string, number>();
  /** The launches announced since the ferret's last look: its clocks start again from that instant. */
  private readonly launchedAt = new Map<string, number>();
  /** When a nudge was DELIVERED to this launch of each ferret (the receipt, not the decision): step 3 follows only that. */
  private readonly delivered = new Map<string, number>();
  /** Nudges accepted but not yet delivered: the send to look for. */
  private readonly receipts = new Map<string, string>();
  private readonly watchedEpisodes = new Map<string, string>();
  /** The last launch announced for each ferret, ever this run: a gate refuses an act planned before it. */
  private readonly lastLaunch = new Map<string, number>();
  private readonly paces = new Map<string, PaceTrack>();
  private readonly marks = new Map<
    string,
    GraceMarks & {
      readonly afterGrace?: { readonly until: number; readonly wall: number; readonly track: LivenessTrack };
    }
  >();
  /**
   * Valid observation of silence since the resume words were delivered, per ferret: milliseconds on the monotonic clock, KEYED to
   * the episode (`pressedAt`) — a window of one episode is never another's.
   */
  private readonly silent = new Map<
    string,
    { readonly key: string; readonly ms: number; readonly lastMono: number; readonly floor: number }
  >();
  private lastMono: number | undefined;
  private armedAtMs: number | undefined;
  private lastTickMs: number | undefined;
  /** Monotonic end of the last complete look that saw something. Repeated overlong looks are stalled. */
  private lastSightedTickMs: number | undefined;

  /** Looks made so far: the idle ones are looked at every Nth. */
  private looks = 0;

  /** Until when no quiet question is asked about a ferret, because no model answered the last one. */
  private readonly judgeUnavailableUntil = new Map<string, number>();
  /** How long each ferret had been quiet at its last look: a ferret quiet for ninety seconds is looked at whole, so a question or a nudge never rests on a stale read. */
  private readonly lastQuiet = new Map<string, number>();

  /**
   * `tickSeconds` is how often a look runs; `judgingSeconds` the unit every short window is measured in (default: the look);
   * `idleLookSeconds` how often a ferret that waits on its owner is looked at (default: every look).
   */
  constructor(
    private readonly ports: WardenLivenessPorts,
    readonly tickSeconds: number,
    readonly judgingSeconds: number = tickSeconds,
    private readonly idleLookSeconds: number = tickSeconds,
  ) {}

  /** The on-time looks in a row that may see nothing of a ferret. */
  private get missedLooksLimit(): number {
    return Math.max(1, Math.round(MISSED_LOOKS_SECONDS / this.tickSeconds));
  }

  private monotonicMs(): number {
    return this.ports.monotonicMs?.() ?? this.ports.nowMs();
  }

  /** Start the grace period: until a tick has had the chance to run, every ferret counts as watched. */
  arm(): void {
    this.armedAtMs = this.monotonicMs();
  }

  /**
   * A ferret was launched — started, resumed, revived, restarted or relaunched for a model switch. Every clock of
   * its starts again at THIS instant: silence from before the launch (a pane that was stopped for minutes, a track
   * a quick relaunch left behind) is never the new run's. The next look rebuilds its track from here.
   */
  launched(sessionId: string): void {
    const nowMs = this.ports.nowMs();
    this.tracks.delete(sessionId);
    this.missedLooks.delete(sessionId);
    this.delivered.delete(sessionId);
    this.receipts.delete(sessionId);
    this.watchedEpisodes.delete(sessionId);
    this.silent.delete(sessionId);
    this.firstLookAt.set(sessionId, nowMs);
    this.launchedAt.set(sessionId, nowMs);
    this.lastLaunch.set(sessionId, nowMs);
    this.paces.delete(sessionId);
    this.marks.set(sessionId, { launchedAtMs: this.monotonicMs() });
  }

  /** Start stays open until done, bounded by one ten-minute episode; only later strong work renews an exhausted episode. */
  compacted(sessionId: string, phase: 'start' | 'done'): void {
    const now = this.monotonicMs(),
      before = this.marks.get(sessionId);
    const compactionBeganAtMs = before?.compactionBeganAtMs ?? now;
    this.marks.set(sessionId, {
      ...before,
      ...(phase === 'start'
        ? { compactionBeganAtMs, compactionRunning: true as const, compactedAtMs: undefined }
        : { compactionBeganAtMs, compactionRunning: false as const, compactedAtMs: now }),
    });
  }

  inGrace(sessionId: string): boolean {
    const end = graceUntilMs(this.marks.get(sessionId) ?? {});
    return end !== undefined && this.monotonicMs() < end;
  }

  isCompacting(sessionId: string): boolean {
    return compactionOpen({ nowMs: this.monotonicMs(), ...this.marks.get(sessionId) });
  }

  private settings(target: LivenessTarget) {
    const settings = reflexSettingsFor(target, this.tickSeconds, this.judgingSeconds);
    const learned = hungAfterSeconds(this.paces.get(target.id)?.pace);
    // Learning may defer the frozen verdict; it must never shorten the existing wait (including explicit settings).
    return { ...settings, frozenAfterSeconds: Math.max(settings.frozenAfterSeconds, learned ?? 0) };
  }

  /**
   * A nudge was typed to the ferret and Mailbox said `delivered`, or only gave a `sendId` whose delivery a later look will find.
   * Step 3 follows a DELIVERED nudge only: a failed, queued-forever or skipped one is never one. Cleared by a launch and by any life sign.
   */
  nudgeSent(sessionId: string, sendId: string | undefined, delivered: boolean): void {
    if (delivered) this.delivered.set(sessionId, this.ports.nowMs());
    else if (sendId !== undefined) this.receipts.set(sessionId, sendId);
  }

  /** Whether a launch of the ferret was announced after `ms`: an act planned before it is for a ferret that is gone. */
  launchedSince(sessionId: string, ms: number): boolean {
    return (this.lastLaunch.get(sessionId) ?? Number.NEGATIVE_INFINITY) > ms;
  }

  /**
   * Whether a FRESH look shows the ferret doing anything the last tick did not see: a command running, a work counter or the
   * token count moved, or the model wrote something newer. A look that could not read the screen or the transcript, or a
   * ferret this monitor has no track of, answers a reason too — nothing is proved quiet by what was not seen. Read only.
   */
  freshLife(target: LivenessTarget, sample: LivenessSample): string | undefined {
    const before = this.tracks.get(target.id);
    if (before === undefined) return 'it has not been watched yet';
    if (sample.paneHash === undefined || sample.model === undefined)
      return 'its screen or transcript could not be read';
    if (sample.subprocessAlive === true) return 'a command is running under it';
    const after = foldLivenessSample(before, sample, target.turn, this.ports.nowMs());
    const moved = (key: 'lastTokenAdvanceAt' | 'lastCounterAdvanceAt'): boolean =>
      after.ledger[key] !== before.ledger[key];
    if (moved('lastTokenAdvanceAt') || moved('lastCounterAdvanceAt')) return 'its work counters moved';
    const seen = instantMs(before.modelAt);
    const now = instantMs(sample.model.at);
    if (now !== undefined && (seen === undefined || now > seen))
      return 'the model has written since it was last looked at';
    return undefined;
  }

  disarm(): void {
    this.armedAtMs = undefined;
    this.lastSightedTickMs = undefined;
  }

  /**
   * A tick the outage gate skipped: nothing was looked at, so the monitor did not stall and the next tick is not late, and the
   * time that passed is no ferret's silence after an Escape (a window being counted starts again from now).
   */
  rest(): void {
    const nowMs = this.ports.nowMs();
    const mono = this.ports.monotonicMs?.() ?? nowMs;
    this.lastTickMs = nowMs;
    this.lastMono = mono;
    if (this.armedAtMs !== undefined) this.lastSightedTickMs = nowMs;
    for (const [id, window] of this.silent) this.silent.set(id, { ...window, lastMono: mono });
  }

  /**
   * One tick. A tick that runs well after it was due — the host was starved — moves every ferret's
   * anchor to now instead of judging it: the silence it would measure is partly the machine's.
   */
  tick(options: { readonly nudgeAllowed: boolean; readonly interrupted?: undefined }): Promise<readonly ReflexEvent[]>;
  /** With the ladder's episodes (id → where each stands, from the Warden's durable state) the monitor also tells the ladder. */
  tick(options: {
    readonly nudgeAllowed: boolean;
    readonly interrupted?: ReadonlyMap<string, InterruptWatch>;
  }): Promise<readonly (ReflexEvent | LadderEvent)[]>;
  async tick(options: {
    readonly nudgeAllowed: boolean;
    readonly interrupted?: ReadonlyMap<string, InterruptWatch> | undefined;
  }): Promise<readonly (ReflexEvent | LadderEvent)[]> {
    const interrupted = options.interrupted;
    const nowMs = this.ports.nowMs();
    const floorMs = await this.ports.silenceFloor?.().catch((): undefined => undefined);
    const mono = this.ports.monotonicMs?.() ?? nowMs;
    // Late by EITHER clock: a starved host (monotonic) and a clock that was set (wall) both leave time nobody observed.
    const wallGap = this.lastTickMs === undefined ? undefined : nowMs - this.lastTickMs;
    const monoGap = this.lastMono === undefined ? undefined : mono - this.lastMono;
    const clockJumped =
      (wallGap !== undefined && wallGap < 0) ||
      (monoGap !== undefined && monoGap < 0) ||
      (wallGap !== undefined && monoGap !== undefined && Math.abs(wallGap - monoGap) >= LIVENESS_LAG_MS);
    const late =
      (this.lastTickMs !== undefined && nowMs - this.lastTickMs - this.judgingSeconds * 1000 >= LIVENESS_LAG_MS) ||
      (this.lastMono !== undefined && mono - this.lastMono - this.judgingSeconds * 1000 >= LIVENESS_LAG_MS);
    const everyNth = Math.max(1, Math.round(this.idleLookSeconds / this.tickSeconds));
    this.looks += 1;
    this.lastTickMs = nowMs;
    this.lastMono = mono;
    // An interrupted ferret stays watched while its status says so: the interrupt itself moves it there.
    const known = await this.ports.targets();
    const targets = known.filter(
      target =>
        ACTIVE_MONITORED.includes(target.status) ||
        (target.status === 'interrupted' && interrupted?.has(target.id) === true),
    );
    const present = new Set(targets.map(target => target.id));
    const starting = new Set(known.filter(target => target.status === 'starting').map(target => target.id));
    for (const id of new Set([
      ...this.tracks.keys(),
      ...this.missedLooks.keys(),
      ...this.firstLookAt.keys(),
      ...this.launchedAt.keys(),
      ...this.marks.keys(),
      ...this.paces.keys(),
      ...this.watchedEpisodes.keys(),
      ...this.judgeUnavailableUntil.keys(),
      ...this.lastQuiet.keys(),
    ])) {
      if (present.has(id) || starting.has(id)) continue;
      this.tracks.delete(id);
      this.missedLooks.delete(id);
      this.firstLookAt.delete(id);
      this.launchedAt.delete(id);
      this.paces.delete(id);
      this.marks.delete(id);
      this.watchedEpisodes.delete(id);
      this.judgeUnavailableUntil.delete(id);
      this.lastQuiet.delete(id);
    }
    // Reflex messages/frozen marks are the parent's. Holds protect only open ladder episodes.
    const episodeSteps = new Map<string, () => void>();
    const holdIds = new Set<string>();
    const events: (ReflexEvent | LadderEvent)[] = [];
    const blind: string[] = [];
    for (const target of targets) {
      // A ferret that waits on its owner is looked at every Nth look (one value, WARDEN_IDLE_LOOK_SECONDS); the others every look.
      // A ferret never looked at is looked at in the very first round, resting or not: every reader of a track (the fresh look of a
      // pick-up, a nudge, a stop) needs one, and a resting ferret would otherwise have none until its second look.
      if (
        everyNth > 1 &&
        waitingOnOwner(target.turnState, false) &&
        this.looks % everyNth !== 0 &&
        this.tracks.has(target.id)
      )
        continue;
      if (!this.firstLookAt.has(target.id)) this.firstLookAt.set(target.id, nowMs);
      const watch = interrupted?.get(target.id);
      // A ferret that waits on its owner is quiet by nature and judged on nothing it reads: only the others are looked at whole when quiet.
      const whole =
        watch !== undefined ||
        (!waitingOnOwner(target.turnState, false) &&
          (this.lastQuiet.get(target.id) ?? 0) >= WHOLE_LOOK_AFTER_QUIET_SECONDS);
      const taken = await this.ports.sample(target, { whole }).catch((): LivenessSample => ({}));
      // A ferret the owner drives is watched for no sign of life, and tells only (`no-sign-of-life`): its own work is the clock, never the
      // owner's typing. The transcript digest moves with every line the owner sends, so for such a ferret the model's own newest event stands
      // in for it: a person who writes every few minutes to a turn that never answers does not keep it "alive".
      const driven = target.mode === 'interactive';
      const drivenWatched = driven && drivenMayRun('no-sign-of-life', target.mode);
      // Only when the model's lines WERE read (a read with no model line yet is `{}` and stays silence): a transcript that could not be read
      // for them is never silence, so the digest stays.
      const sample: LivenessSample =
        drivenWatched && taken.model !== undefined ? { ...taken, transcriptHash: taken.model.at } : taken;
      const launchMs = this.launchedAt.get(target.id);
      this.launchedAt.delete(target.id);
      let previous = this.tracks.get(target.id);
      if (watch?.at !== undefined) this.watchedEpisodes.set(target.id, watch.at);
      else if (this.watchedEpisodes.delete(target.id)) {
        // Its hang is over and its track begins anew: what was seen before is forgotten, so no silence is measured from before this look either.
        previous = undefined;
        this.firstLookAt.set(target.id, nowMs);
        this.delivered.delete(target.id);
        this.receipts.delete(target.id);
        this.silent.delete(target.id);
      }
      let looked = foldLivenessSample(previous, sample, target.turn, nowMs);
      const attempt = watch?.nudge?.at;
      if (attempt !== undefined && previous !== undefined && previous.nudgedAt !== attempt) {
        const { frozenAt: _frozen, ...fresh } = looked;
        looked = { ...fresh, anchorAt: attempt, nudgedAt: attempt, frozenTicks: 0 };
        this.delivered.delete(target.id);
        this.receipts.delete(target.id);
        this.silent.delete(target.id);
      }
      // A launch announced since the last look: the clock began then, not at this look.
      const folded = launchMs === undefined ? looked : { ...looked, anchorAt: new Date(launchMs).toISOString() };
      const lagged = late ? { ...folded, anchorAt: new Date(nowMs).toISOString(), frozenTicks: 0 } : folded;
      // Silence starts at the later of its last sign of life and the end of the last outage: the pick-up comes first.
      const anchored =
        floorMs !== undefined && floorMs > Date.parse(lagged.anchorAt)
          ? { ...lagged, anchorAt: new Date(floorMs).toISOString() }
          : lagged;
      // A ferret at its prompt or on a question is waiting on its owner: a nudge would only type into
      // their conversation. (Its helpers used to look like a live subprocess and hid this.)
      // Mid-turn only: a ferret at its prompt or on a question is never judged. A driven ferret is judged only where the table says so.
      const handedBack = target.waiting || (driven && !drivenWatched);
      // Never a message, a key or an Escape into a ferret the owner drives: it is only SEEN (a frozen mark the sweep tells).
      const mayNudge = options.nudgeAllowed && !driven;
      let grace = this.inGrace(target.id);
      const lookWall = this.ports.nowMs() - nowMs;
      const lookMono = (this.ports.monotonicMs?.() ?? this.ports.nowMs()) - mono;
      const timely = lookWall >= 0 && lookMono >= 0 && lookWall < LIVENESS_LAG_MS && lookMono < LIVENESS_LAG_MS;
      const before = this.tracks.get(target.id);
      const marks = this.marks.get(target.id);
      if (marks?.compactionBeganAtMs !== undefined && !this.isCompacting(target.id)) {
        const until = graceUntilMs({ ...marks, launchedAtMs: undefined });
        const old = marks.afterGrace?.until === until ? marks.afterGrace : undefined;
        const counters = sample.pane === undefined ? undefined : paneWorkCounters(sample.pane);
        const baseline = old ?? { until, wall: nowMs - (mono - until), track: { ...looked, counters } };
        const modelAt = instantMs(sample.model?.at);
        const modelWork =
          modelAt !== undefined &&
          modelAt <= nowMs &&
          modelAt > baseline.wall &&
          modelAt > (instantMs(before?.modelAt) ?? -Infinity) &&
          (old === undefined || modelAt > (instantMs(old.track.modelAt) ?? -Infinity));
        const countersWork =
          old !== undefined &&
          old.track.turn === target.turn &&
          before?.turn === target.turn &&
          (['tokens', 'elapsedSeconds'] as const).some(key => {
            const value = looked.counters?.[key],
              atExpiry = old.track.counters?.[key],
              previous = before.counters?.[key];
            return (
              value !== undefined &&
              atExpiry !== undefined &&
              previous !== undefined &&
              value > atExpiry &&
              value > previous
            );
          });
        if (timely && !late && !clockJumped && (modelWork || countersWork)) {
          this.marks.set(target.id, {
            ...(marks.launchedAtMs === undefined ? {} : { launchedAtMs: marks.launchedAtMs }),
          });
          grace = this.inGrace(target.id);
        } else if (
          old === undefined ||
          old.track.turn !== target.turn ||
          (['tokens', 'elapsedSeconds'] as const).some(
            key => old.track.counters?.[key] === undefined && counters?.[key] !== undefined,
          )
        ) {
          const observed = old?.track.turn === target.turn ? { ...old.track.counters, ...counters } : counters;
          this.marks.set(target.id, {
            ...marks,
            afterGrace: { ...baseline, track: { ...looked, counters: observed } },
          });
        }
      }
      // A younger command that only passes by is none of the judge's business: it hears of the look as of one that named no command.
      const { subprocessKey, subprocessAlive: _alive, subprocessName: _name, treeCpuMs: _cpu, ...screenOnly } = sample;
      const passing = subprocessKey !== undefined && subprocessKey !== looked.ledger.subprocessKey;
      const commandSinceMs = instantMs(looked.ledger.subprocessSince);
      const command = await this.ports.longProcess?.(
        { ...target, ...(commandSinceMs === undefined ? {} : { commandSinceMs }) },
        passing ? screenOnly : sample,
        nowMs,
        declaredLongWork(target, nowMs),
      );
      const longReal = command === 'working';
      const held = command === 'waiting';
      const suspended =
        late ||
        !timely ||
        handedBack ||
        waitingOnOwner(target.turnState, false) ||
        declaredLongWork(target, nowMs) ||
        grace ||
        longReal ||
        held;
      const normal =
        !suspended && !clockJumped && (sample.paneHash !== undefined || sample.transcriptHash !== undefined);
      this.paces.set(target.id, foldPace(this.paces.get(target.id), anchored.ledger, target.turn, normal));
      // A command the look reads as real work is movement: the old quiet flag (sus_subprocess) must not call it stuck.
      // While it waits for its next look the flag is only held back: the screen's own clock runs on. Said anew at every look, never carried over.
      const { commandHeld: _before, ...seen } = anchored.ledger;
      const working = {
        ...anchored,
        ledger: {
          ...seen,
          ...(longReal ? { lastMeaningfulPaneAt: new Date(nowMs).toISOString() } : {}),
          ...(held ? { commandHeld: true as const } : {}),
        },
      };
      const step = reflexStep(working, nowMs, this.settings(target), {
        nudgeAllowed: mayNudge,
        suspended,
      });
      this.tracks.set(target.id, step.track);
      this.lastQuiet.set(target.id, step.assessment.quietSeconds);
      // Watched only when the look SAW something: a ferret whose screen and transcript both could not be
      // read is exactly the one nothing is watching.
      if (sample.paneHash !== undefined || sample.transcriptHash !== undefined) this.missedLooks.delete(target.id);
      else blind.push(target.id);
      // The model step: at the nudge as before, and now also after two quiet minutes of a ferret whose signals are mixed. Time with a
      // hold of the owner, a declared wait, grace after a start or a compaction, a late look or a lost connection counts for no question
      // (the same `suspended` test as every other verdict), and nothing is asked when nothing could be done with the answer.
      const quietQuestion =
        !suspended &&
        mayNudge &&
        !step.nudge &&
        step.track.nudgedAt === undefined &&
        step.assessment.quietSeconds >= JUDGE_AFTER_QUIET_SECONDS &&
        (this.judgeUnavailableUntil.get(target.id) ?? 0) <= nowMs &&
        !(await this.held(target.id));
      const judged =
        step.nudge || quietQuestion ? await this.judged(target, step, anchored, sample, nowMs, step.nudge) : step;
      const modelAt = instantMs(sample.model?.at);
      const lastAct = instantMs(watch?.lastActAt ?? watch?.pressedAt ?? watch?.nudge?.at ?? watch?.at);
      const progressAfter =
        lastAct !== undefined &&
        ((modelAt !== undefined && modelAt > lastAct && modelAt <= nowMs) ||
          (watch?.nudge !== undefined && previous !== undefined && previous.turn !== target.turn) ||
          (previous !== undefined &&
            [looked.ledger.lastTokenAdvanceAt, looked.ledger.lastCounterAdvanceAt].some(
              stamp => (instantMs(stamp) ?? -Infinity) > lastAct,
            )));
      // Restoring an episode is not another nudge and a cold baseline is not an answer.
      const settledBy =
        watch?.at === undefined || progressAfter
          ? judged
          : {
              ...judged,
              nudge: false,
              track: { ...judged.track, nudgedAt: watch.nudge?.at ?? watch.at },
            };
      // A driven ferret is told only while its turn is WORKING and its screen was READ. At its prompt (the owner pressed Escape) or on a
      // question nobody is silent: the mark is dropped, so a notice already told closes at the next look. A look that read no screen (an ACP
      // runner has none, a failed sample on a busy computer is `{}`) is no verdict either way: it sets no NEW mark and keeps an old one, so the
      // same hang is never closed and told again under a new instant.
      const notWorking = drivenWatched && target.turnState !== 'working';
      const noScreen = drivenWatched && !notWorking && taken.paneHash === undefined && taken.pane === undefined;
      const settled = notWorking
        ? withoutFrozen(settledBy)
        : noScreen
          ? before === undefined
            ? withoutFrozen(settledBy)
            : { ...settledBy, nudge: false, frozen: false, track: before }
          : settledBy;
      if (settled.track !== step.track) this.tracks.set(target.id, settled.track);
      // A nudge that was never delivered, or whose delivery a life sign has since ended, is not one step 3 may follow.
      if (settled.track.nudgedAt === undefined) {
        this.delivered.delete(target.id);
        this.receipts.delete(target.id);
      }
      const owed = this.receipts.get(target.id);
      if (owed !== undefined && (await this.ports.receipt?.(target.id, owed).catch(() => false)) === true) {
        this.receipts.delete(target.id);
        this.delivered.set(target.id, nowMs);
      }
      if (settled.nudge)
        events.push({ sessionId: target.id, kind: 'nudge', assessment: settled.assessment, launch: target.launch });
      if (settled.frozen) events.push({ sessionId: target.id, kind: 'frozen', assessment: settled.assessment });
      if (interrupted !== undefined) {
        if (
          (watch !== undefined && watch.phase !== 'stopped' && watch.phase !== 'stop-requested') ||
          before?.nudgedAt !== undefined
        )
          holdIds.add(target.id);
        episodeSteps.set(target.id, () => {
          if (watch !== undefined && progressAfter) {
            this.silent.delete(target.id);
            events.push({ sessionId: target.id, kind: 'answered', launch: target.launch });
            return;
          }
          // Step 3 is for a ferret CONFIRMED frozen AFTER a nudge that was DELIVERED to this launch, not suspended, and read this tick.
          const courtesy =
            watch?.nudge !== undefined &&
            !(watch.nudge.delivery === 'not-delivered' && watch.nudge.tries < 2) &&
            watch.nudge.tries > 0;
          const deliveredAt = this.delivered.get(target.id) ?? (courtesy ? instantMs(watch.nudge?.at) : undefined);
          const frozenMs = instantMs(settled.track.frozenAt);
          const read = sample.paneHash !== undefined && sample.model !== undefined;
          const due =
            mayNudge &&
            !suspended &&
            read &&
            deliveredAt !== undefined &&
            frozenMs !== undefined &&
            frozenMs >= deliveredAt;
          // The window belongs to a confirmed Escape that is being counted; in any other state there is none.
          if (watch?.phase !== 'pressed' || watch.pressedAt === undefined) this.silent.delete(target.id);
          if (watch === undefined || watch.phase === 'intended') {
            if (due) events.push({ sessionId: target.id, kind: 'interrupt', launch: target.launch });
            // An intended Escape that was never confirmed is not a step the ferret took: once it shows life it is forgotten.
            else if (watch !== undefined && watch.at === undefined && read && settled.track.nudgedAt === undefined)
              events.push({ sessionId: target.id, kind: 'answered', launch: target.launch });
            return;
          }
          if (watch.phase !== 'pressed' || watch.pressedAt === undefined) return;
          // After a CONFIRMED Escape the ferret is judged only on what it does next. A turn that is over is no reason to let it go:
          // only a declared wait, an interactive pane (the owner's), a question, or a relaunch since is.
          const pressedMs = Date.parse(watch.pressedAt);
          const left =
            target.waiting ||
            target.mode === 'interactive' ||
            target.turnState === 'needs-input' ||
            this.launchedSince(target.id, pressedMs);
          // Silence is observed time only: an unreadable look, a late tick or a first look adds none (and starts the count again).
          // Only time after the resume words were DELIVERED, and never time the owner held it (a hold, or one that cannot be read, restarts it).
          const before = this.silent.get(target.id);
          const counting =
            watch.messaged === 'delivered' &&
            read &&
            !late &&
            timely &&
            !clockJumped &&
            !grace &&
            !declaredLongWork(target, nowMs);
          const afterAct = watch.lastActAt ?? watch.pressedAt;
          // An outage that ended since the count began starts it again: time the internet was down is nobody's silence.
          const floor = floorMs ?? 0;
          const same = before !== undefined && before.key === afterAct && before.floor === floor;
          const counted = counting && same ? before.ms + Math.max(0, mono - before.lastMono) : 0;
          this.silent.set(target.id, { key: afterAct, ms: counted, lastMono: mono, floor });
          const look = left ? 'answered' : lookAfterInterrupt(afterAct, settled.track, sample, counted);
          if (look !== 'waiting') events.push({ sessionId: target.id, kind: look, launch: target.launch });
        });
      }
    }
    if (interrupted !== undefined)
      for (const [id, watch] of interrupted) {
        if (present.has(id)) continue;
        if (watch.phase !== 'stopped' && watch.phase !== 'stop-requested') holdIds.add(id);
        episodeSteps.set(id, () => {
          this.silent.delete(id);
          events.push({ sessionId: id, kind: 'answered' });
        });
      }
    // All bounded reads start together, after samples and receipts, immediately before episode transitions.
    const holds = new Map(await Promise.all([...holdIds].map(async id => [id, await this.held(id)] as const)));
    for (const [id, advance] of episodeSteps) {
      if (holds.get(id) === true) this.silent.delete(id);
      else advance();
    }
    // A tick blind to EVERY ferret of several failed as a whole: the monitor's (or the host's) fault, not
    // any one ferret's — `stalled` says it once if it lasts. A tick that started late or ran long saw a
    // starved host, so its blind looks are counted against no ferret either.
    const endMs = this.ports.nowMs();
    const blindToAll = targets.length >= 2 && blind.length === targets.length;
    const endMono = this.monotonicMs();
    const complete =
      endMs >= nowMs && endMs - nowMs < LIVENESS_LAG_MS && endMono >= mono && endMono - mono < LIVENESS_LAG_MS;
    if (!blindToAll && complete) this.lastSightedTickMs = endMono;
    if (!blindToAll && complete && !late)
      for (const id of blind) this.missedLooks.set(id, (this.missedLooks.get(id) ?? 0) + 1);
    return events;
  }

  /** Whether the owner holds the ferret now; a port that is missing holds nothing, one that fails holds everything. */
  private async held(sessionId: string): Promise<boolean> {
    if (this.ports.ownerHold === undefined) return false;
    return (await this.ports.ownerHold(sessionId).catch(() => 'the hold could not be read')) !== undefined;
  }

  /**
   * The model step over a nudge the reflex has just chosen. Clean silence (no work counter ever moved) is nudged as before.
   * With mixed signals one question is asked — and not again until a nudge interval has passed:
   *   stuck → the nudge stands
   *   working → leave it (the ferret stays un-nudged, so nothing is frozen on a guess)
   *   unsure, a failed call, or no model to ask → no nudge on a guess, but the frozen backstop keeps counting:
   *     only a `frozen` verdict (a long silence, no strong life-sign) can act, and frozen is a report, never a kill.
   * Inside the re-ask window an unsure ferret takes that same no-nudge, frozen-capable step, so a wedged ferret
   * with a hesitant or failing model is still reported.
   */
  private async judged(
    target: LivenessTarget,
    step: ReflexStep,
    before: LivenessTrack,
    sample: LivenessSample,
    nowMs: number,
    atNudge: boolean,
  ): Promise<ReflexStep> {
    const ports = this.ports;
    if (ports.judge === undefined || !workCountersMoved(step.track.ledger)) return step;
    const settings = this.settings(target);
    /** No nudge, nothing frozen on a guess: the track as it was, minus the nudge, with the question's time. */
    const hold = (judgedAt: string | undefined, streak: number): ReflexStep => {
      const { nudgedAt: _nudged, judgedUnsure: _unsure, ...rest } = step.track;
      return {
        ...step,
        nudge: false,
        track: {
          ...rest,
          ...(judgedAt === undefined ? {} : { judgedAt }),
          ...(streak > 0 ? { judgedStreak: streak } : {}),
          frozenTicks: 0,
        },
      };
    };
    /** No nudge, but `frozenTicks` keep counting so the frozen step still fires; `judgedAt` throttles the next ask. */
    const frozenOnly = (judgedAt: string | undefined, unsure = false): ReflexStep => {
      const quiet = reflexStep(before, nowMs, settings, { nudgeAllowed: false, suspended: false });
      // An unsure answer stays unsure for its whole window: a sign-of-life test inside the step can strip it from a ferret asked early.
      return judgedAt === undefined
        ? quiet
        : { ...quiet, track: { ...quiet.track, judgedAt, ...(unsure ? { judgedUnsure: true } : {}) } };
    };
    const asked = before.judgedAt === undefined ? Number.NaN : Date.parse(before.judgedAt);
    const streak = before.judgedStreak ?? 0;
    // Left alone after `working` for 15 min, then 30, 60 .. four hours (the answers in a row); asked again after `unsure` in five minutes.
    const leftAloneMs =
      before.judgedUnsure === true
        ? JUDGE_UNSURE_AGAIN_SECONDS * 1000
        : growingBlessingMs(JUDGE_WORKING_BASE_MINUTES, Math.max(0, streak - 1));
    if (Number.isFinite(asked) && nowMs - asked < leftAloneMs) {
      // `unsure` keeps the frozen backstop; `working` holds (the track records which).
      return before.judgedUnsure === true ? frozenOnly(before.judgedAt, true) : hold(before.judgedAt, streak);
    }
    // No model answered a moment ago: not asked again before the pause is over (each question reads the Warden's settings and state).
    if ((this.judgeUnavailableUntil.get(target.id) ?? 0) > nowMs) return atNudge ? frozenOnly(undefined) : step;
    const verdict = await ports
      .judge(target, { assessment: step.assessment, ledger: step.track.ledger, sample, nowMs })
      .catch((): StuckVerdict => 'unsure');
    const at = new Date(nowMs).toISOString();
    if (verdict === 'stuck') {
      if (atNudge) return step;
      // Asked before the nudge was due: a stuck answer nudges at once, as the reflex would have at five minutes.
      const { frozenAt: _earlier, ...fresh } = step.track;
      return {
        track: { ...fresh, nudgedAt: at, frozenTicks: 0 },
        nudge: true,
        frozen: false,
        assessment: step.assessment,
      };
    }
    if (verdict === 'unavailable') {
      this.judgeUnavailableUntil.set(target.id, nowMs + JUDGE_UNAVAILABLE_AGAIN_SECONDS * 1000);
      return atNudge ? frozenOnly(undefined) : step;
    }
    if (verdict === 'working') return hold(at, streak + 1);
    const quiet = frozenOnly(at);
    return { ...quiet, track: { ...quiet.track, judgedUnsure: true } };
  }

  /**
   * Whether the monitor itself has stopped seeing: armed, and no complete look that saw anything
   * has finished for five minutes (since it was armed, when none has). While it is stalled
   * no ferret is watched, and that is ONE fault of this daemon, not one per ferret.
   */
  stalled(): boolean {
    if (this.armedAtMs === undefined) return false;
    const since = this.lastSightedTickMs ?? this.armedAtMs;
    return this.monotonicMs() - since >= STALLED_SECONDS * 1000;
  }

  /** The ledger the monitor has built for a ferret, or `undefined` when it has none. */
  ledger(sessionId: string): WardenLivenessLedger | undefined {
    return this.tracks.get(sessionId)?.ledger;
  }

  /**
   * When this daemon first looked at a working ferret, this run — or `undefined` before any tick has.
   * The sus classifiers measure silence from no earlier than this: silence a restarted daemon did not
   * observe (its documents' last transcript instant is from before the restart) is no evidence.
   */
  observedSince(sessionId: string): string | undefined {
    const at = this.firstLookAt.get(sessionId);
    return at === undefined ? undefined : new Date(at).toISOString();
  }

  /** Since when a browser the ferret launched has been running under its pane, this turn. */
  leftoverBrowserSince(sessionId: string): string | undefined {
    return this.tracks.get(sessionId)?.leftoverBrowserSince;
  }

  /**
   * Where the reflex stands with a ferret, for the status route (Surfaces S4): `nudged` only while a DELIVERED nudge stands (a refused,
   * failed or queued one is not one), `checking` while the model step is unsure and nothing was nudged. Read only; `undefined` is no step.
   */
  ladderStep(sessionId: string): { readonly step: 'checking' | 'nudged'; readonly since?: string } | undefined {
    const track = this.tracks.get(sessionId);
    if (track === undefined) return undefined;
    if (track.nudgedAt !== undefined)
      return this.delivered.has(sessionId) ? { step: 'nudged', since: track.nudgedAt } : undefined;
    return track.judgedUnsure === true && track.judgedAt !== undefined
      ? { step: 'checking', since: track.judgedAt }
      : undefined;
  }

  /** When the ferret was confirmed frozen, this episode. */
  frozenAt(sessionId: string): string | undefined {
    return this.tracks.get(sessionId)?.frozenAt;
  }

  /**
   * Whether the monitor is watching a ferret: armed, still inside its first three ticks (before which no
   * ferret can have been looked at), or not {@link stalled} and fewer than the missed-looks limit
   * (90 s of on-time looks) in a row saw nothing of it. A ferret no tick has reached yet — one started since the
   * last — has missed nothing, so it is watched.
   */
  watching(sessionId: string): boolean {
    if (this.armedAtMs === undefined) return false;
    if (this.monotonicMs() - this.armedAtMs < MISSED_LOOKS_SECONDS * 1000) return true;
    if (this.stalled()) return false;
    return (this.missedLooks.get(sessionId) ?? 0) < this.missedLooksLimit;
  }
}
