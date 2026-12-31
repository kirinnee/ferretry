/**
 * "LAST TOUCHED" AND THE ACTIVITY STATE (`board-design.md` §3.3), derived at read time from session
 * liveness and the tasks, never stored.
 *
 * - **Attribution.** A session's liveness touches exactly one card: its `config.focusCard`. A lead with
 *   forty tasks touches only the one it is on.
 * - **Signals** are read, never detected: a session's strong life-signs (`lastTokenAdvanceAt`,
 *   `lastTranscriptAt`, `lastSubprocessAt`/`subprocessSince`, `lastActivityAt`) after the Warden's
 *   liveness ledger is laid over them; every history event on the task; and a linked PR's merge. A pane
 *   redraw or a config write alone is never activity, the way the Warden reasons (`warden/detect.ts`).
 * - **Roll-up.** `lastTouchedAt(task)` is the latest of its own signals and every live descendant's
 *   `lastTouchedAt`, so a helper's work makes its lead's task active.
 * - **States**, first match wins: `active` → a task that stands for a reason (`why-stands.ts`) is `idle` → `orphaned` → `stale` →
 *   `idle`. A closed or dropped task is `idle`: nobody's clock runs on it.
 *
 * One roster read serves a whole board read: everything below is a pure function of it.
 */
import {
  isTake,
  type Task,
  type TaskId,
  type TaskActivity,
  type TaskRef,
  STALE_AFTER_MINUTES,
  type StandsFor,
} from '../../../contract/index.ts';
import { effectiveAssignee } from './authority.ts';
import { blockedBy, restCategory } from './graph.ts';
import { MAX_LINEAGE_DEPTH } from './lineage.ts';
import type {
  ActivityDeriver,
  ActivityInputs,
  BoardClock,
  LeadToldReader,
  LoopNowReader,
  TaskActivityFacts,
} from './ports.ts';
import type { Taker } from './have-it.ts';
import { restsSinceMs, type StandsQuestion, whyItStands } from './why-stands.ts';
import { prHistory } from '../../../contract/pr-selection.ts';

/**
 * A ferret's state as the board reads it: Ferrets' four states (`FerretState`). `stopped` is the one a ferret never
 * leaves on its own; today's `completed`, `failed`, `stalled`, `stopped` and `kill_failed` are all `stopped` here.
 */
export type FerretStatus = 'starting' | 'working' | 'idle' | 'stopped';

/** Whose turn it is in a ferret's conversation. */
type FerretTurnState = 'working' | 'your-turn' | 'needs-input';

/** Statuses a ferret never leaves without being resumed. */
const isTerminalStatus = (status: FerretStatus): boolean => status === 'stopped';

/** A strong signal this recent makes its task `active` even between turns. */
export const ACTIVE_WINDOW_MS = 2 * 60_000;

/** A ferret's own word that nobody has to look after it, since when, and until when and for whom or what if it said so. */
export interface FerretWord {
  readonly does: 'waits' | 'works';
  readonly since: string;
  readonly until?: string;
  readonly forWhom?: string;
  readonly forWhat?: string;
}

/** One session as the board reads it. Every instant is the later of its documents and the Warden's ledger. */
export interface FerretLiveness {
  readonly id: string;
  readonly status: FerretStatus;
  readonly turnState?: FerretTurnState;
  /** The task its activity is attributed to (`config.focusCard`). */
  readonly focusCard: TaskRef | null;
  /** What it said of itself: that it waits on purpose (`fy signal waiting`), or that it works for long (`working --for`). */
  readonly word?: FerretWord;
  /** What it says it waits for, in words; of one that starts, its place in the line of starts. */
  readonly waitsFor?: string;
  /** The session that started it (`config.parent`); absent for a root. */
  readonly lead?: string;
  /**
   * Its configuration document was read and is an object, so an absent `lead` really says it was started by nobody.
   * Without it an absent `lead` only means nothing could be learned, which is never taken for a root.
   */
  readonly configRead?: true;
  /** It is the owner's own chat (`config.mode`): board notices reach it only when nobody else is left. */
  readonly interactive?: boolean;
  readonly lastTokenAdvanceAt?: string;
  readonly lastTranscriptAt?: string;
  readonly lastSubprocessAt?: string;
  /** Open while a tool command runs under its pane. */
  readonly subprocessSince?: string;
  readonly lastActivityAt?: string;
}

/** Every session this daemon holds, read once. A held session missing from `sessions` could not be read. */
export interface FerretRoster {
  readonly held: ReadonlySet<string>;
  readonly sessions: ReadonlyMap<string, FerretLiveness>;
}

/** The sessions, as one read. The board's only liveness IO. */
export interface FerretLivenessSource {
  roster(): Promise<FerretRoster>;
}

/**
 * Holds some sessions' standing still while a decision resting on it is committed. `work` is handed a roster of
 * exactly `ids`, read fresh AFTER the hold was taken, and no write to those sessions lands until it settles: a
 * session that was seen alive cannot end, and one seen ended cannot resume, between the read and the commit.
 * `work` must not write the sessions it holds.
 */
export interface FerretLivenessGuard {
  settled<T>(ids: readonly string[], work: (fresh: FerretRoster) => Promise<T>): Promise<T>;
}

/** Whether a session is there to do work: `dead` is gone or finished; `unknown` could not be read. */
export type FerretPresence = 'alive' | 'dead' | 'unknown';

export const presenceOf = (roster: FerretRoster, ferret: string): FerretPresence => {
  if (!roster.held.has(ferret)) return 'dead';
  const session = roster.sessions.get(ferret);
  if (session === undefined) return 'unknown';
  return isTerminalStatus(session.status) ? 'dead' : 'alive';
};

/**
 * The nearest session above `ferret` that is alive (its lead, else the lead's lead, an ended one skipped), walked
 * up the roster's `lead`; `null` when none is. A loop or a chain past {@link MAX_LINEAGE_DEPTH} ends the walk.
 */
export const nearestLiveLead = (roster: FerretRoster, ferret: string): string | null => {
  const seen = new Set<string>([ferret]);
  let current = ferret;
  while (seen.size <= MAX_LINEAGE_DEPTH) {
    const lead = roster.sessions.get(current)?.lead;
    if (lead === undefined || lead === '' || seen.has(lead)) return null;
    if (presenceOf(roster, lead) === 'alive') return lead;
    seen.add(lead);
    current = lead;
  }
  return null;
};

/** Thinking, or running a tool, right now. */
export const isWorking = (session: FerretLiveness): boolean =>
  !isTerminalStatus(session.status) &&
  (session.status === 'working' || session.turnState === 'working' || session.subprocessSince !== undefined);

const instant = (value: string | undefined): number => (value === undefined ? Number.NaN : Date.parse(value));

/** A session's latest strong life-sign, or `undefined` when it has none. */
export const strongSignalAt = (session: FerretLiveness): string | undefined => {
  let latest: string | undefined;
  for (const value of [
    session.lastTokenAdvanceAt,
    session.lastTranscriptAt,
    session.lastSubprocessAt,
    session.subprocessSince,
    session.lastActivityAt,
  ]) {
    if (Number.isFinite(instant(value)) && (latest === undefined || instant(value) > instant(latest))) latest = value;
  }
  return latest;
};

/** The stale threshold of a task, in milliseconds: its lane's, or that of Triage while nobody has begun it; `null` when it is never stale. */
export const taskStaleAfterMs = (task: Task): number | null => {
  const minutes = STALE_AFTER_MINUTES[restCategory(task)];
  return minutes === null ? null : minutes * 60_000;
};

interface Touch {
  readonly at: string;
  readonly by: string | null;
}

const latest = (left: Touch | null, right: Touch | null): Touch | null => {
  if (left === null) return right;
  if (right === null) return left;
  return instant(right.at) > instant(left.at) ? right : left;
};

/** The task's own touch: its history, its merged PRs and the sessions focused on it. */
const ownTouch = (task: Task, focused: readonly FerretLiveness[]): Touch | null => {
  let touch: Touch | null = null;
  // That a ferret says it has the task is nothing that happened on it.
  for (const event of task.history.filter(each => !isTake(each)))
    touch = latest(touch, { at: event.at, by: event.actor.kind === 'ferret' ? event.actor.ferret : null });
  for (const pr of prHistory(task)) if (pr.mergedAt !== null) touch = latest(touch, { at: pr.mergedAt, by: null });
  for (const session of focused) {
    const at = strongSignalAt(session);
    if (at !== undefined) touch = latest(touch, { at, by: session.id });
  }
  return touch;
};

interface Walked {
  readonly touch: Touch | null;
  readonly active: boolean;
  /** This task's ferret, or a descendant's, is alive (or could not be read, so is not called dead). */
  readonly live: boolean;
}

/**
 * Every task's activity from one roster. Linear in tasks plus sessions: each task is walked once and its
 * result memoized. A loop in `parent` (a damaged board) is cut where it closes, and what was walked
 * through a cut is not memoized, so every task on the loop still sees the whole loop.
 */
export const deriveActivities = (
  inputs: ActivityInputs,
  roster: FerretRoster,
  nowMs: number,
  /** Where each task's loop is (told by Loops): the words of the line on its card. */
  loop?: LoopNowReader,
  /** What the lead of a task was told (`leads-told.ts`). */
  told?: LeadToldReader,
): ReadonlyMap<TaskId, TaskActivityFacts> => {
  const focused = new Map<TaskId, FerretLiveness[]>();
  for (const session of roster.sessions.values()) {
    const ref = session.focusCard;
    if (ref === null || !inputs.index.isLocal(ref)) continue;
    const list = focused.get(ref.id);
    if (list === undefined) focused.set(ref.id, [session]);
    else list.push(session);
  }

  const walked = new Map<TaskId, Walked>();
  const walking = new Set<TaskId>();
  let cut = false;
  const walk = (task: Task): Walked => {
    const done = walked.get(task.id);
    if (done !== undefined) return done;
    if (walking.has(task.id)) {
      cut = true;
      return { touch: null, active: false, live: false };
    }
    const outer = cut;
    cut = false;
    walking.add(task.id);
    const sessions = focused.get(task.id) ?? [];
    let touch = ownTouch(task, sessions);
    let active = sessions.some(
      session => isWorking(session) || nowMs - instant(strongSignalAt(session)) <= ACTIVE_WINDOW_MS,
    );
    // An UNASSIGNED task still in the backlog is nobody's work yet: it falls to its owner only as a default,
    // so the owner being alive keeps nothing under a parent alive. Counted, a lead's live session hid every
    // task whose ferret had finished behind one Todo child it had not handed out (&F240, 2026-10-31).
    const unclaimed = task.assignee === null && restCategory(task) === 'backlog';
    let live = !unclaimed && presenceOf(roster, effectiveAssignee(task)) !== 'dead';
    for (const child of inputs.index.children(task.id)) {
      if (child.dropped !== null) continue;
      const below = walk(child);
      touch = latest(touch, below.touch);
      active ||= below.active;
      live ||= below.live;
    }
    const result = { touch, active, live };
    walking.delete(task.id);
    if (!cut) walked.set(task.id, result);
    cut ||= outer;
    return result;
  };

  const activities = new Map<TaskId, TaskActivityFacts>();
  for (const task of inputs.cards) {
    const { touch, active } = walk(task);
    const { activity, stands } = stateOf(
      task,
      { touch, active },
      inputs,
      roster,
      { nowMs, focused: focused.get(task.id) ?? [], ...(told === undefined ? {} : { told }) },
      walk,
    );
    // One line says where the task is now: why it stands, else where its loop is.
    const line = stands?.line ?? loop?.line(task.id);
    activities.set(task.id, {
      lastTouchedAt: touch?.at ?? null,
      touchedBy: touch?.by ?? null,
      activity,
      ...(stands === undefined ? {} : { stands: stands.why }),
      ...(line === undefined ? {} : { loopNow: line }),
    });
  }
  return activities;
};

/** A ferret that said it has a task, as it is now. */
const takerOf = (roster: FerretRoster, id: string, told: LeadToldReader | undefined): Taker => {
  const ferret = roster.sessions.get(id);
  const signalAt = ferret === undefined ? undefined : strongSignalAt(ferret);
  const leadToldAt = told?.about?.(id)?.at;
  return {
    presence: presenceOf(roster, id),
    works: ferret !== undefined && isWorking(ferret),
    ...(signalAt === undefined ? {} : { signalAt }),
    ...(ferret?.word === undefined ? {} : { word: ferret.word }),
    ...(leadToldAt === undefined ? {} : { leadToldAt }),
  };
};

const stateOf = (
  task: Task,
  own: Pick<Walked, 'touch' | 'active'>,
  inputs: ActivityInputs,
  roster: FerretRoster,
  asked: Pick<StandsQuestion, 'nowMs' | 'focused' | 'told'>,
  walk: (task: Task) => Walked,
): { readonly activity: TaskActivity; readonly stands?: StandsFor } => {
  const held = inputs.rounds?.has(task.id) === true;
  const category = restCategory(task, held);
  if (task.dropped !== null || category === 'closed') return { activity: 'idle' };
  // A round run holds its task: whoever the assignee is, the task is being worked, so it is never orphaned and never stale while it runs.
  if (own.active || held) return { activity: 'active' };
  const ferret = roster.sessions.get(effectiveAssignee(task));
  const nobodyLives =
    category === 'active' &&
    presenceOf(roster, effectiveAssignee(task)) === 'dead' &&
    nearestLiveLead(roster, effectiveAssignee(task)) === null &&
    !inputs.index.children(task.id).some(child => child.dropped === null && walk(child).live);
  const question: StandsQuestion = {
    ...asked,
    nobodyLives,
    task,
    inputs,
    ferret,
    atWork: ferret !== undefined && isWorking(ferret),
    takerOf: id => takerOf(roster, id, asked.told),
    touchedAtMs: instant(own.touch?.at ?? task.createdAt),
    staleAfterMs: taskStaleAfterMs(task),
  };
  const stands = whyItStands(question);
  if (stands !== undefined) return { activity: 'idle', stands };
  // Just after a boot Loops has not yet said which runs there are: a task at work is not judged orphaned or stale for lacking one.
  if (task.work?.stage === 'work' && inputs.rounds?.settling?.() === true) return { activity: 'idle' };
  if (nobodyLives) return { activity: 'orphaned' };
  // What is left waits for a task that can never be finished: nobody's clock, and the card says so with its own mark.
  if (blockedBy(task, inputs.index).length > 0) return { activity: 'idle' };
  const { staleAfterMs, nowMs } = question;
  const restedAt = ferret === undefined ? undefined : strongSignalAt(ferret);
  return {
    activity: staleAfterMs !== null && nowMs - restsSinceMs(question, restedAt) > staleAfterMs ? 'stale' : 'idle',
  };
};

/** The activity deriver over the sessions this daemon holds: one roster read per board read. */
export class LivenessActivityDeriver implements ActivityDeriver {
  constructor(
    private readonly ports: {
      readonly sessions: FerretLivenessSource;
      readonly clock: BoardClock;
      readonly loop?: LoopNowReader;
      readonly told?: LeadToldReader;
    },
  ) {}

  async derive(inputs: ActivityInputs): Promise<ReadonlyMap<TaskId, TaskActivityFacts>> {
    return deriveActivities(
      inputs,
      await this.ports.sessions.roster(),
      Date.parse(this.ports.clock.now()),
      this.ports.loop,
      this.ports.told,
    );
  }
}
