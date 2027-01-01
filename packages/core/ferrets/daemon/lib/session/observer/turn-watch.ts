import type { SessionTurnState } from '../../protocol/session.ts';
import type { SessionId } from '../../session-id.ts';
import {
  isTurnStatus,
  type SessionTurnPorts,
  type SessionTurnWatcher,
  TURN_WATCH_INTERVAL_MS,
  type TurnObservation,
  type TurnWatchReport,
  type TurnWatchSession,
} from '../peers/turn.ts';
import { stepTurn, type TurnFacts, type TurnLook, type TurnStateChange } from './turn.ts';

/** The longest a quiet pane waits between two looks (RULING #44: 2 s up to 10 s, back to 2 s on any change). */
export const TURN_WATCH_QUIET_MAX_MS = 10_000;

/**
 * How long a pane waits before its next look: back to the 2 s tick on anything that moved, and one tick longer each
 * time a look found it quiet, up to {@link TURN_WATCH_QUIET_MAX_MS}. Pure.
 */
export function nextLookDelayMs(delayMs: number, quiet: boolean): number {
  if (!quiet) return TURN_WATCH_INTERVAL_MS;
  return Math.min(TURN_WATCH_QUIET_MAX_MS, Math.max(TURN_WATCH_INTERVAL_MS, delayMs) + TURN_WATCH_INTERVAL_MS);
}

/** So many looks IN A ROW a pane that drew may bring while its picture stays the same; then it waits like a still one. */
const REPAINTS_MAX = 5;

/** What a session's pace remembers: how long it waits, when it is next due, the frame and facts it last saw. */
interface Pace {
  readonly delayMs: number;
  readonly dueMs: number;
  readonly frame: string | undefined;
  readonly facts: string;
  /** In how many rounds in a row the pane drew and its look showed the same picture again. */
  readonly repaints: number;
  /** Its last look failed: it waits in full, however often its pane draws. */
  readonly failed?: true;
}

/** The ports the paced watch reads through: today's turn ports, plus the hand-back to the loop and the failure sink. */
export interface PacedTurnPorts extends SessionTurnPorts {
  /** Hands the event loop back (one pane per turn of the loop): no tick is one long synchronous slice. */
  yieldToLoop(): Promise<void>;
  /**
   * Whether the ferret's owner stores a question that is open now (the host's `turn.question-open` probe, which
   * Conversation answers from its `question.json`): one read per look. Absent when nothing answers, and a probe that
   * throws reads as absent for that look, so the turn is decided as it was before the probe existed.
   */
  questionOpen?(id: SessionId): Promise<boolean>;
  /**
   * The UNIX second each of these sessions' panes last drew, from one question for all of them. Asked once a tick, and only
   * when a quiet pane would be left alone in it. A session it does not name (no such pane, no answer, an answer that came too
   * late) keeps its wait; it never throws and never holds a tick up for long. Absent: every quiet pane waits its time.
   */
  drewAt?(ids: readonly SessionId[]): Promise<ReadonlyMap<SessionId, number> | undefined>;
  /**
   * Told of a session a tick could not decide, so the host can say so; the tick goes on with the next one. A failure
   * {@link failureKey} names is told ONCE, until its key changes or the session records a turn again.
   */
  failed?(id: SessionId, error: unknown): void;
  /**
   * What makes a failure the SAME failure (a refused document: its file, its kind and the file's version etag), or
   * `undefined` for one that is told every time it happens. No key, no dedupe.
   */
  failureKey?(error: unknown): string | undefined;
  /**
   * Told when a look AGREES with the recorded turn: it decided the turn the document already holds, so nothing is
   * recorded. What follows the recorded turn (the ferret's registry state) may still disagree with it: a launch moves
   * the ferret to `working` without touching the document, and a resume that lands before a tick saw the old pane gone
   * keeps the last run's `your-turn` there. If the new run's turns all end between two looks, no look ever records a
   * change, so only this tells the follower the turn it should be on. Absent: nothing follows an agreeing look.
   *
   * `since` is when the oldest look the agreement rests on was taken: this look's for a confirmed one, the look before
   * it for two unconfirmed frames. A follower moved AFTER `since` (a launch) must not take it: that frame may be the
   * old pane's.
   */
  agreed?(id: SessionId, state: SessionTurnState, since: string): void;
  /**
   * Told when a turn began and ended between two looks: the transcript proves it, no look saw it at work, and the recorded turn is
   * `your-turn` before and after, so no change says it. Once per turn; two such turns in one wait are told as one. `over` is when the
   * turn ended: a follower that moved since (a launch, or an end already told) must not take it. Absent: a quick turn is told to nobody.
   */
  passed?(id: SessionId, over: string): void;
}

/** The frame identity a look carries: its digest, `absent` for no pane, `undefined` when the runner gave none. */
function frameOf(look: TurnLook | undefined): string | undefined {
  if (look === undefined) return undefined;
  return look.pane === undefined ? 'absent' : look.pane.frame;
}

/** Everything a recorded fact a look decides against: a change to any of them is a reason to look again at once. */
function factsKey(facts: TurnFacts): string {
  return JSON.stringify([
    facts.status,
    facts.turn,
    facts.pendingQuestion ?? null,
    facts.turnState ?? null,
    facts.turnPrompt ?? null,
    facts.permissionRequest?.id ?? null,
    facts.harnessDialog?.id ?? null,
  ]);
}

/** Whether the next look could decide nothing new: what was seen agrees with what is recorded. */
function settled(observation: TurnObservation | undefined, recorded: SessionTurnState | undefined): boolean {
  return observation === undefined || observation.state === recorded;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * THE TURN WATCH, PACED PER PANE — today's `SessionTurnWatcher` (`lib/session/turn/service.ts`), the one owner of
 * `turnState`, run on the main thread at today's 2 s tick (RULING #44, the inline host instead of a worker per ferret).
 *
 * WHAT IS NEW: IDLE BACK-OFF. Today a quiet pane cost nothing on the main thread because its worker slept until tmux
 * said it drew. Here the tick looks, so a pane whose frame did not change, whose recorded facts did not change and
 * whose look decided nothing waits one tick longer before its next look, up to 10 s; a recorded fact that moves — a
 * recorded turn, a send that recorded `working` — brings it back to 2 s at once. So does a pane that DREW since its last
 * look, when the host can say so for all panes in one question ({@link PacedTurnPorts.drewAt}), asked after the looks that are
 * due: a ferret that stood quiet and asks is looked at on the next tick. One that only repaints the same picture is left to its
 * wait after {@link REPAINTS_MAX} such looks, until the picture changes or it stands still for a round. Where nobody can say, a redraw is seen at the next look
 * that is due. A short turn that starts and ends inside a wait is never SEEN at work, but it is told once at the look after it,
 * from the transcript ({@link PacedTurnPorts.passed}); GAP(observer): only for a harness whose transcript is read here.
 * A session the tick could not decide (a damaged document) waits the full 10 s, not one tick. A pane that is drawing (a spinner, a
 * clock) changes every frame and is looked at every 2 s, exactly as today's worker throttle did. The two-frame
 * confirmation of an unconfirmed `your-turn` is never slowed: an observation that disagrees with the record is not
 * quiet.
 *
 * NO LONG BLOCK: one session at a time, the loop handed back between every two (`yieldToLoop`), so a tick over a large
 * fleet is many short slices, never one long one.
 *
 * Everything else is today's: one session at a time, a tick never overlaps the next, the previous observation is the
 * only memory, and a failure is reported per session while the others are still watched.
 */
export class PacedTurnWatcher implements SessionTurnWatcher {
  readonly intervalMs = TURN_WATCH_INTERVAL_MS;
  private readonly previous = new Map<SessionId, TurnObservation | undefined>();
  /** When the look behind {@link previous} was taken (epoch ms), so an agreement can say what it rests on. */
  private readonly lookedAt = new Map<SessionId, number>();
  private readonly paces = new Map<SessionId, Pace>();
  /** How many times each session was woken: a look compares it across itself, so a wake it overlapped is kept. */
  private readonly wakes = new Map<SessionId, number>();
  /** The key of the failure last told per session (see {@link tell}). */
  private readonly told = new Map<SessionId, string>();
  private running = false;

  constructor(private readonly ports: PacedTurnPorts) {}

  async run(): Promise<TurnWatchReport | undefined> {
    // A tick slower than the interval must not overlap the next one: two would race the same record.
    if (this.running) return undefined;
    this.running = true;
    try {
      return await this.tick();
    } catch {
      return undefined;
    } finally {
      this.running = false;
    }
  }

  async tick(): Promise<TurnWatchReport> {
    const sessions = await this.ports.sessions();
    const changed = new Map<SessionId, TurnStateChange>();
    const failures = new Map<SessionId, string>();
    const look = async (session: TurnWatchSession, drew: boolean): Promise<void> => {
      try {
        const change = await this.watch(session, drew);
        if (change !== undefined) changed.set(session.id, change);
      } catch (error) {
        failures.set(session.id, message(error));
        this.backOff(session);
        this.tell(session.id, error);
      }
    };
    const waiting: TurnWatchSession[] = [];
    for (const session of sessions) {
      if (this.waits(session)) waiting.push(session);
      else await look(session, false);
      await this.ports.yieldToLoop();
    }
    // Only now who drew is asked: a slow answer never holds up a look that is due.
    for (const session of await this.drewAmong(waiting)) {
      await look(session, true);
      await this.ports.yieldToLoop();
    }
    const roster = new Set(sessions.map(session => session.id));
    for (const id of this.previous.keys()) if (!roster.has(id)) this.previous.delete(id);
    for (const id of this.lookedAt.keys()) if (!roster.has(id)) this.lookedAt.delete(id);
    for (const id of this.paces.keys()) if (!roster.has(id)) this.paces.delete(id);
    for (const id of this.told.keys()) if (!roster.has(id)) this.told.delete(id);
    for (const id of this.wakes.keys()) if (!roster.has(id)) this.wakes.delete(id);
    return { changed, failures };
  }

  /** Whether the session's pane can be left alone: it is live, nothing recorded about it moved, and its look is not due. */
  private waits(session: TurnWatchSession): boolean {
    const pace = this.paces.get(session.id);
    return (
      isTurnStatus(session.state.status) &&
      pace !== undefined &&
      pace.facts === factsKey(session.state) &&
      Date.parse(this.ports.clock.now()) < pace.dueMs
    );
  }

  /**
   * The waiting sessions whose pane drew at or after the SECOND of its last look. The times are whole seconds, so a pane that
   * drew in the very second it was looked at counts too: it is looked at once more, and never missed. One that only repaints
   * the same picture ({@link REPAINTS_MAX}) is left to its wait.
   */
  private async drewAmong(waiting: readonly TurnWatchSession[]): Promise<readonly TurnWatchSession[]> {
    if (this.ports.drewAt === undefined || waiting.length === 0) return [];
    const times = await this.ports.drewAt(waiting.map(session => session.id)).catch(() => undefined);
    return waiting.filter(({ id }) => {
      const drewAt = times?.get(id);
      const lookedMs = this.lookedAt.get(id);
      const pace = this.paces.get(id);
      if (drewAt === undefined || lookedMs === undefined || pace === undefined || pace.failed === true) return false;
      if (drewAt >= Math.floor(lookedMs / 1_000)) return pace.repaints < REPAINTS_MAX;
      // A round in which it did not draw: the count starts anew.
      if (pace.repaints > 0) this.paces.set(id, { ...pace, repaints: 0 });
      return false;
    });
  }

  /**
   * Tells the host of a failure, once per distinct failure: one damaged `state.json` is said once, not on every look
   * that meets it again, and said again only when what is wrong with it changes (its key), or after the session recorded
   * a turn (it was mended) and then broke again. A failure with no key is told every time.
   */
  private tell(id: SessionId, error: unknown): void {
    let key: string | undefined;
    try {
      key = this.ports.failureKey?.(error);
    } catch {}
    if (key !== undefined && this.told.get(id) === key) return;
    if (key === undefined) this.told.delete(id);
    else this.told.set(id, key);
    try {
      this.ports.failed?.(id, error);
    } catch {}
  }

  /**
   * A session this tick could not decide (a damaged document, a refused write) waits the longest quiet wait before
   * its next look, so it is looked at once per {@link TURN_WATCH_QUIET_MAX_MS} and not on every tick (and told once:
   * {@link tell}). Anything recorded about it that moves (its facts) still brings it back at once.
   */
  private backOff(session: TurnWatchSession): void {
    const nowMs = Date.parse(this.ports.clock.now());
    const previous = this.paces.get(session.id);
    this.paces.set(session.id, {
      delayMs: TURN_WATCH_QUIET_MAX_MS,
      dueMs: nowMs + TURN_WATCH_QUIET_MAX_MS - TURN_WATCH_INTERVAL_MS / 2,
      frame: previous?.frame,
      facts: factsKey(session.state),
      repaints: 0,
      failed: true,
    });
  }

  /**
   * Something the watch did not see happened to this session's pane (Ferrets typed into it): forget its pace, so its next
   * look is due on the next tick and the wait starts over at 2 s. A session never seen is left as it is. A wake that lands
   * while that session's look is in flight is not lost: that look's pace was decided before the delivery, so it keeps
   * no frame and is due again on the next tick.
   */
  wake(id: SessionId): void {
    this.paces.delete(id);
    this.wakes.set(id, (this.wakes.get(id) ?? 0) + 1);
  }

  /** How long the session waits between looks now (for the live readout and tests); `undefined` before its first. */
  delayOf(id: SessionId): number | undefined {
    return this.paces.get(id)?.delayMs;
  }

  /** The probe's answer for one look; a probe that is absent or throws says nothing (`undefined`), never "no". */
  private async questionOpen(id: SessionId): Promise<boolean | undefined> {
    try {
      return await this.ports.questionOpen?.(id);
    } catch {
      return undefined;
    }
  }

  /**
   * Tells the host a look that recorded nothing because it decided exactly the recorded turn (see
   * {@link PacedTurnPorts.agreed}), by the rule that would have RECORDED it (`settleTurnState`): a confirmed
   * observation on sight, an unconfirmed `your-turn` when the look before it said the same. The fake Claude (and a real
   * one whose last record carries no `end_turn`) leaves a transcript that never proves the end, so its prompt is only
   * ever an unconfirmed `your-turn`: a confirmed-only rule left jajuan `working` for ever. Two frames may straddle a
   * kill and a resume inside one tick, so the agreement carries when its OLDER look was taken, and the host refuses one
   * older than its own last move.
   */
  private tellAgreed(
    session: TurnWatchSession,
    observation: TurnObservation | undefined,
    before: TurnObservation | undefined,
    lookedMs: number,
    lookedBeforeMs: number | undefined,
  ): void {
    const recorded = session.state.turnState;
    if (recorded === undefined || observation === undefined || observation.state !== recorded) return;
    const sinceMs = observation.confirmed ? lookedMs : before?.state === observation.state ? lookedBeforeMs : undefined;
    if (sinceMs === undefined) return;
    try {
      this.ports.agreed?.(session.id, recorded, new Date(sinceMs).toISOString());
    } catch {}
  }

  private tellPassed(id: SessionId, overMs: number): void {
    try {
      this.ports.passed?.(id, new Date(overMs).toISOString());
    } catch {}
  }

  private async watch(session: TurnWatchSession, drew: boolean): Promise<TurnStateChange | undefined> {
    const live = isTurnStatus(session.state.status);
    const nowMs = Date.parse(this.ports.clock.now());
    const facts = factsKey(session.state);
    const pace = this.paces.get(session.id);
    const woken = this.wakes.get(session.id);
    let look: TurnLook | undefined;
    if (live) {
      const [transcript, pane, questionOpen] = await Promise.all([
        this.ports.transcript(session.id),
        this.ports.pane(session.id),
        this.questionOpen(session.id),
      ]);
      look = { transcript, pane, questionOpen, nowMs };
    }
    const before = this.previous.get(session.id);
    const lookedBeforeMs = this.lookedAt.get(session.id);
    const step = stepTurn(session.state, before, look);
    this.previous.set(session.id, step.observation);
    this.lookedAt.set(session.id, nowMs);
    const change = step.change;
    const frame = frameOf(look);
    const quiet =
      pace !== undefined &&
      frame !== undefined &&
      pace.frame === frame &&
      pace.facts === facts &&
      change === undefined &&
      settled(step.observation, session.state.turnState);
    // Woken while this look was out: what it saw is from before the delivery, so the next tick looks again, afresh.
    const wokenSince = this.wakes.get(session.id) !== woken;
    const delayMs = wokenSince
      ? TURN_WATCH_INTERVAL_MS
      : nextLookDelayMs(pace?.delayMs ?? TURN_WATCH_INTERVAL_MS, quiet);
    // Due half a tick early, so a timer that fires a little late never costs a pane a whole extra tick.
    this.paces.set(session.id, {
      delayMs,
      dueMs: nowMs + delayMs - TURN_WATCH_INTERVAL_MS / 2,
      frame: wokenSince ? undefined : frame,
      facts,
      repaints: !quiet ? 0 : drew ? pace.repaints + 1 : pace.repaints,
    });
    if (change === undefined) {
      if (step.passed === undefined) this.tellAgreed(session, step.observation, before, nowMs, lookedBeforeMs);
      else this.tellPassed(session.id, step.passed);
      return undefined;
    }
    let recorded: boolean;
    try {
      recorded = await this.ports.record(session.id, change, this.ports.clock.now());
    } finally {
      // After the write: whoever acts at that turn's end reads the limit it met, or the one it let go. Told too when the write failed.
      if (step.passed !== undefined) this.tellPassed(session.id, step.passed);
    }
    // A write that missed (the turn moved under the lock) never sent the hint: forget its bit, so the next look raises it again.
    // The same for the limit mark: a limit that was not written must be seen as new by the next look.
    if (!recorded && step.observation !== undefined && (change.loginEndedHint === true || change.limit !== undefined))
      this.previous.set(session.id, {
        ...step.observation,
        ...(change.loginEndedHint === true ? { loginEndedHint: undefined } : {}),
        limitKey: undefined,
      });
    // The writer read the document under its lock and did not throw: whatever was wrong with it has been mended.
    this.told.delete(session.id);
    return recorded ? change : undefined;
  }
}
