import type { BootRecoveryRow } from '../../contract/boot-recovery.ts';
/**
 * Auto-revive: which dead sessions the Warden starts again, and in what order.
 *
 * THE RULE. The Warden revives a session that died ABNORMALLY — nobody chose its end — and never one that
 * ended on purpose. "Chose" is read from the session's own journal, from its LAST terminal event only:
 *
 * - `session.exited` with status `failed` is the one revivable end: the terminal vanished (tmux crashed or
 *   was restarted), a signal killed the agent, or the agent exited non-zero.
 * - a session whose status is `login_ended` is never revived in place (see {@link classifyEnd}).
 * - `session.stopped` (anyone stopped it), `session.completed` (the done marker), `session.failed` (it never
 *   started, or a revive already failed) and a clean exit are all decisions or repeats; a restart would undo
 *   the decision or repeat the failure.
 *
 * THE LIMITS, so a crash can never become a loop. A death older than the window is last week's fleet, not
 * this crash; a ferret that keeps dying waits longer before each revive (10 s, 20 s, 40 s … 5 min) and goes to another login on
 * its third death in a row ({@link reviveStep}, `revive-backoff.ts`); no ferret is revived more than {@link REVIVE_HOURLY_CAP}
 * times in a rolling hour (the next death is left dead and the owner is told once); a fleet-wide death (three sessions inside ten
 * seconds — the tmux server went) is revived in waves, leads first, children after their lead; and two revived sessions that die
 * again within two minutes (or more than half of a wave doing so) open a circuit breaker that stops every revive for a while.
 *
 * GAP (declared): no out-of-memory evidence is recorded anywhere today — a kill by the kernel's OOM killer
 * looks like SIGKILL (or exit 137) and is worded as exactly that. Nothing here claims "out of memory"; the
 * day an exit carries that fact, it is one more {@link ReviveCause}.
 *
 * GAP (declared): sessions carry no archived flag in this tree, so there is nothing to filter on for
 * "archived". An archived session would be `stopped` or `completed` first, which this rule already refuses.
 *
 * Pure: no IO, no clock (`nowMs` is a parameter), no globals.
 */

import type { WardenReviveConfig } from './protocol.ts';
import { type CutCommand, cutCommandNote } from './cut-command.ts';
import { focusTaskBrief, type WardenFocusTask } from './focus-task.ts';
import { type ReviveStep, type ReviveStreak, reviveStep } from './revive-backoff.ts';
import { instantMs, pacificOf } from './time.ts';
import { fleetWaves } from './fleet-waves.ts';

/** One journal event, as the revive reads it. */
export interface ReviveEvent {
  readonly type: string;
  readonly time: string;
  readonly data: unknown;
}

/** Why a session's terminal ended, in the words the revive message and the Warden page use. */
export type ReviveCause =
  | { readonly kind: 'tmux_crashed' }
  | { readonly kind: 'terminal_gone' }
  /** The machine restarted: the ferret's own cause record shows it ran under an earlier boot (`reboot.ts`). */
  | { readonly kind: 'reboot' }
  | { readonly kind: 'signal'; readonly signal: number }
  | { readonly kind: 'agent_crashed'; readonly exitCode: number };

/** Why a failed session is left as it is. */
type ReviveLeaveReason =
  | 'not_failed'
  | 'stopped'
  | 'completed'
  | 'start_failed'
  | 'clean_exit'
  | 'lease_held'
  | 'login_ended'
  | 'unrecorded_exit'
  | 'no_terminal_event';

export type EndVerdict =
  | { readonly kind: 'revive'; readonly cause: ReviveCause; readonly diedAt: string }
  | { readonly kind: 'leave'; readonly why: ReviveLeaveReason };

/** Why a session that would have been revived was not, as journalled. */
export type ReviveRefusal =
  | 'stopped'
  | 'breaker_open'
  | 'too_old'
  | 'held_too_long'
  | 'parent_stopped'
  | 'hourly_cap'
  | `refused:${string}`;

const TERMINAL_EVENTS: ReadonlySet<string> = new Set([
  'session.exited',
  'session.stopped',
  'session.completed',
  'session.failed',
]);

const SIGNAL_NAMES: Readonly<Record<number, string>> = {
  1: 'SIGHUP',
  2: 'SIGINT',
  3: 'SIGQUIT',
  4: 'SIGILL',
  6: 'SIGABRT',
  7: 'SIGBUS',
  8: 'SIGFPE',
  9: 'SIGKILL',
  11: 'SIGSEGV',
  13: 'SIGPIPE',
  14: 'SIGALRM',
  15: 'SIGTERM',
};

/** The conventional name of a signal number, or the number itself when it has none here. */
export function signalName(signal: number): string {
  return SIGNAL_NAMES[signal] ?? `signal ${signal}`;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const positiveInteger = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;

/**
 * What a shell reports for a process a signal killed: 128 plus the signal. Read as the signal, because
 * "the agent crashed (exit 137)" would hide that something killed it from outside.
 */
const SHELL_SIGNAL_BASE = 128;
const SHELL_SIGNAL_LAST = 159;

/**
 * The status a runtime wrapper exits when it refuses a launch because another live writer holds the conversation
 * (`fy history claim`, 75 = `EX_TEMPFAIL`; the runtimes plugin's `HISTORY_CLAIM_HELD_EXIT_CODE` names the same number).
 */
const LEASE_HELD_EXIT_CODE = 75;

/**
 * Whether the session's last terminal event is an abnormal death, and which.
 *
 * `status` is the session's status NOW: only a `failed` session is a candidate, so a session someone has
 * already revived, stopped or finished since is never touched. `events` run oldest first.
 */
export function classifyEnd(status: string, events: readonly ReviveEvent[]): EndVerdict {
  // A ferret whose LOGIN ended is never started again where it was: the login is dead, so a revive could only die the
  // same way. The auth-fail exit it ends in outranks `failed` (Ferrets), and the Warden's move or the sign-in is what
  // brings it back.
  if (status === 'login_ended') return { kind: 'leave', why: 'login_ended' };
  if (status !== 'failed') return { kind: 'leave', why: 'not_failed' };
  const last = events.findLast(event => TERMINAL_EVENTS.has(event.type));
  if (last === undefined) return { kind: 'leave', why: 'no_terminal_event' };
  if (last.type === 'session.stopped') return { kind: 'leave', why: 'stopped' };
  if (last.type === 'session.completed') return { kind: 'leave', why: 'completed' };
  if (last.type === 'session.failed') return { kind: 'leave', why: 'start_failed' };
  const data = isRecord(last.data) ? last.data : {};
  if (data.status !== 'failed') return { kind: 'leave', why: 'clean_exit' };
  const exitCode = typeof data.exitCode === 'number' && Number.isInteger(data.exitCode) ? data.exitCode : undefined;
  if (exitCode === 0) return { kind: 'leave', why: 'clean_exit' };
  // The wrapper refusing a launch (`fy history claim`: another writer holds the conversation) is not a crash, and a
  // revive would only be refused again.
  if (exitCode === LEASE_HELD_EXIT_CODE) return { kind: 'leave', why: 'lease_held' };
  const signal = positiveInteger(data.signal);
  if (signal !== undefined) return { kind: 'revive', cause: { kind: 'signal', signal }, diedAt: last.time };
  if (exitCode !== undefined) {
    const shellSignal = exitCode - SHELL_SIGNAL_BASE;
    return exitCode > SHELL_SIGNAL_BASE && exitCode <= SHELL_SIGNAL_LAST
      ? { kind: 'revive', cause: { kind: 'signal', signal: shellSignal }, diedAt: last.time }
      : { kind: 'revive', cause: { kind: 'agent_crashed', exitCode }, diedAt: last.time };
  }
  if (data.pane === 'gone') return { kind: 'revive', cause: { kind: 'terminal_gone' }, diedAt: last.time };
  return { kind: 'leave', why: 'unrecorded_exit' };
}

/** The cause in plain words, finishing the sentence "Your terminal ended because …". */
export function causeText(cause: ReviveCause): string {
  switch (cause.kind) {
    case 'tmux_crashed':
      return 'several terminals ended together';
    case 'terminal_gone':
      return 'its terminal disappeared';
    case 'reboot':
      return 'the machine restarted';
    case 'signal':
      return `it was killed by a signal (${signalName(cause.signal)})`;
    case 'agent_crashed':
      return `the agent crashed (exit ${cause.exitCode})`;
  }
}

/** The cause as a short key, for the journal. */
export function causeKey(cause: ReviveCause): string {
  switch (cause.kind) {
    case 'tmux_crashed':
    case 'terminal_gone':
    case 'reboot':
      return cause.kind;
    case 'signal':
      return `signal:${signalName(cause.signal)}`;
    case 'agent_crashed':
      return `exit:${cause.exitCode}`;
  }
}

/** When it happened, the way the owner reads times (Pacific, `Oct 30, 4:59 AM PDT`); an instant that does not parse is said as it came. */
const clock = (at: string): string => {
  const ms = instantMs(at);
  return ms === undefined ? at : pacificOf(ms);
};

/**
 * What a revived session is told.
 *
 * An AUTO session is told why and to carry on, on its focus task when it has one (`focus-task.ts`). An
 * INTERACTIVE one gets the notice only: somebody is typing into that terminal, and an instruction to "continue"
 * would be Ferretry putting words in the owner's turn.
 */
export function reviveMessage(
  cause: ReviveCause,
  diedAt: string,
  mode: 'auto' | 'interactive',
  task?: WardenFocusTask,
  cut?: CutCommand,
): string {
  const notice = `Ferretry started your terminal again: it ended because ${causeText(cause)} at ${clock(diedAt)}.`;
  const cutNote = cut === undefined ? '' : `\n\n${cutCommandNote(cut, mode)}`;
  if (mode === 'interactive') return `${notice}${cutNote}`;
  return (
    `${notice} Your conversation was resumed as it was. Re-read your last turn, then continue from where you stopped` +
    (task === undefined ? '.' : `, on the task below.\n\n${focusTaskBrief(task)}`) +
    cutNote
  );
}

/** One session that died abnormally and is a candidate. */
export interface ReviveSubject {
  /** The core pass's durable handoff; time can cancel it, never create it. */
  readonly recovery?: BootRecoveryRow;
  readonly id: string;
  readonly mode: 'auto' | 'interactive';
  readonly parent?: string;
  readonly cause: ReviveCause;
  readonly diedAt: string;
  /** The login it was on when it died; absent when its record names none (it then never moves to another login). */
  readonly login?: string;
  /** Its cause record was read cleanly and holds no stop for this death: nobody asked for it, so it is a crash (lifecycle case 15). */
  readonly unrecorded?: true;
  /** What the Warden wrote down of this death's waiting: busy time and time nobody looked (see `ReviveState.held`). */
  readonly busyMs?: number;
  readonly awayMs?: number;
  readonly offMs?: number;
  /** Time it waited for a login that did not start (struck off by a move of the Warden's): no age, for as long as the strike stood. */
  readonly struckMs?: number;
}

/** A session as the planner sees the fleet: enough to walk ancestry. */
export interface ReviveFleetEntry {
  readonly id: string;
  readonly status: string;
  readonly parent?: string;
}

/** What the Warden remembers of its own revives, durably. */
export interface ReviveSessionRecord {
  readonly revivedAt: string;
  /** How many times it was revived, ever. */
  readonly attempts: number;
  /** How many of those were for a non-zero exit (a count for the record; no rule reads it any more). */
  readonly crashRevives: number;
  /**
   * The revives of ONE login in a row, kept apart from `recent` (the rolling hour across logins): the backoff and the move read
   * this, so a ferret moved to another login starts that login's count at one (`revive-backoff.ts`).
   */
  readonly streak?: ReviveStreak;
  /**
   * When it was revived, newest last, kept for the last {@link REVIVE_CAP_WINDOW_MS} only: the rolling-hour cap counts
   * these. Absent in a document written before the cap existed, which reads as its one `revivedAt`.
   */
  readonly recent?: readonly string[];
  /**
   * When it was started again AFTER A COMPUTER RESTART, newest last, kept for the last {@link REVIVE_CAP_WINDOW_MS}: its own
   * list, counted against {@link REVIVE_RESTART_CAP} and never against the crash cap, so a restart leaves a trace and a ferret
   * that fills the memory and takes the computer down again and again still ends. Absent until the first one.
   */
  readonly restarts?: readonly string[];
  /** When the owner was told it hit the cap, so one capped ferret raises one sentence an hour and not one per death. */
  readonly capNoticedAt?: string;
}

interface ReviveBatchRecord {
  readonly at: string;
  readonly ids: readonly string[];
  /**
   * The members seen dying again after the wave was revived, remembered across sweeps: a member that died and was handled
   * (revived again) is no longer a failed session, so the next sweep could not count it without this.
   */
  readonly again?: readonly string[];
}

export interface ReviveBreaker {
  readonly openedAt: string;
  readonly until: string;
  readonly why: string;
}

export interface ReviveState {
  readonly sessions: Readonly<Record<string, ReviveSessionRecord>>;
  /** The waves revived, newest last, bounded: the breaker asks how many of one died again. */
  readonly batches: readonly ReviveBatchRecord[];
  readonly breaker?: ReviveBreaker;
  /** Deaths already explained once (`<id>@<diedAt>` → when), so a refusal is journalled once and not every sweep. */
  readonly refused: Readonly<Record<string, string>>;
  /** When the machine's auto-resume switch was first seen OFF; cleared when it is seen on again. */
  readonly offSince?: string;
  /** When the switch was last turned on after being off: a death before this is not revived. Absent: never seen off. */
  readonly armedAt?: string;
  /**
   * Time a death spent waiting that is NOT its age, by `<id>@<finishedAt>`: `busy` is the computer awake with starts held (at most
   * `HELD_BUSY_CAP_MS`), `gap` is nobody looking, the daemon down or the machine asleep (at most `AWAY_CAP_MS`); `gapOver` says
   * the gap ran past its cap. Two sums, so a night asleep never eats the busy allowance.
   */
  readonly held?: Readonly<Record<string, HeldTime>>;
  /** When the Warden last looked at the fleet for deaths: a longer silence than two of its own passes is a gap. */
  readonly lastPassAt?: string;
}

/** The most a death may have waited for a struck-off login that is not counted as its age: a strike is an hour, a login may be struck again. */
export const STRUCK_CAP_MS = 6 * 60 * MINUTE_MS;

export interface HeldTime {
  /** Waited for a login that did not start (struck off by a move of the Warden's); not its age. */
  readonly struck?: number;
  /** Of `gap`, the part spent with the internet down while the daemon was up (so the word names the real reason). */
  readonly off?: number;
  readonly busy?: number;
  readonly gap?: number;
  readonly gapOver?: true;
}

export const EMPTY_REVIVE_STATE: ReviveState = { sessions: {}, batches: [], refused: {} };

/** How many wave records the state keeps. */
export const REVIVE_BATCH_LIMIT = 10;

/** A death this soon after a revive is the revive not taking. */
const REVIVE_QUICK_DEATH_MS = 2 * 60_000;

/**
 * A wave that died again only says the revives did not take when it did so this soon after the wave was brought back: a
 * death hours later is a new event (a crash, or the computer restarting), not the revive failing. Longer than
 * {@link REVIVE_QUICK_DEATH_MS}, which counts every cause.
 */
const REVIVE_WAVE_DEATH_MS = 10 * 60_000;

/**
 * Whether a computer restart within {@link REVIVE_QUICK_DEATH_MS} of a revival counts as a quick death. Owner-side decision
 * (dominik and brent, Dec 24): it does, so ferrets that take the computer down right after they are brought back cannot do
 * it for ever. The one place to turn it off.
 */
const QUICK_RULE_COUNTS_RESTART = true;

/** This many quick deaths at once open the breaker; a single ferret's are the backoff's (`revive-backoff.ts`). */
const QUICK_DEATHS_TO_OPEN = 2;

/** This many deaths this close together is one event, not several. */
const CASCADE_COUNT = 3;
const CASCADE_SPAN_MS = 10_000;

const MINUTE_MS = 60_000;

/** A ferret is revived at most this many times in any rolling hour; the next death inside it is left dead. */
export const REVIVE_HOURLY_CAP = 3;
/**
 * A ferret is started again after a computer restart at most this many times in any rolling hour; the next one is left down and
 * said so. Higher than the crash cap because a restart is mostly the machine's own doing, and counted apart from it.
 */
export const REVIVE_RESTART_CAP = 6;
/** A ferret waits at most this long for a busy computer (time awake with starts held) before it is left, and the lead told. */
export const HELD_BUSY_CAP_MS = 120 * MINUTE_MS;
/** Time nobody looked (daemon down, machine asleep) is taken off a death's age up to this much; beyond it the death is too old. */
export const AWAY_CAP_MS = 12 * 60 * MINUTE_MS;
/** A death held this long by the busy computer is said once: its lead and Recent actions. */
export const BUSY_WORD_AFTER_MS = MINUTE_MS;
export const REVIVE_CAP_WINDOW_MS = 60 * MINUTE_MS;

/** The revives of one ferret that still count toward the hourly cap at `nowMs`, oldest first. */
export function revivesInCapWindow(record: ReviveSessionRecord | undefined, nowMs: number): readonly string[] {
  if (record === undefined) return [];
  return (record.recent ?? [record.revivedAt]).filter(at => nowMs - (instantMs(at) ?? 0) < REVIVE_CAP_WINDOW_MS);
}

/** The starts after a computer restart of one ferret that still count toward {@link REVIVE_RESTART_CAP} at `nowMs`, oldest first. */
export function restartsInCapWindow(record: ReviveSessionRecord | undefined, nowMs: number): readonly string[] {
  return (record?.restarts ?? []).filter(at => nowMs - (instantMs(at) ?? 0) < REVIVE_CAP_WINDOW_MS);
}

/** The restart starts that count after a start at `at`: the ones still in the window, and this one when it follows a restart. */
export function restartsAfter(
  record: ReviveSessionRecord | undefined,
  subject: ReviveSubject,
  nowMs: number,
  at: string,
): readonly string[] {
  const kept = restartsInCapWindow(record, nowMs);
  return byRestart(subject) ? [...kept, at] : kept;
}

/**
 * The revives that count toward the crash cap ({@link REVIVE_HOURLY_CAP}) after a revive at `at`: the ones still in the window, and
 * this one UNLESS it follows a computer restart. A restart start counts only in its own list ({@link restartsAfter}, capped at
 * {@link REVIVE_RESTART_CAP}), so three restarts never leave a real crash down, and a ferret that takes the computer down again
 * and again still ends at the restart cap.
 */
export function revivesAfter(
  record: ReviveSessionRecord | undefined,
  subject: ReviveSubject,
  nowMs: number,
  at: string,
): readonly string[] {
  const kept = revivesInCapWindow(record, nowMs);
  return byRestart(subject) ? kept : [...kept, at];
}

/** The key a death is remembered under once it has been explained. */
export const deathKey = (subject: Pick<ReviveSubject, 'id' | 'diedAt'>): string => `${subject.id}@${subject.diedAt}`;

/**
 * Whether the fleet-wide-death signature is present: {@link CASCADE_COUNT} deaths within
 * {@link CASCADE_SPAN_MS} of each other. Answers the ids that are part of such a cluster.
 */
export function cascadeMembers(subjects: readonly ReviveSubject[]): ReadonlySet<string> {
  const deaths = subjects.map(subject => ({ id: subject.id, at: instantMs(subject.diedAt) ?? 0 }));
  const members = new Set<string>();
  for (const death of deaths) {
    const near = deaths.filter(other => Math.abs(other.at - death.at) <= CASCADE_SPAN_MS);
    if (near.length >= CASCADE_COUNT) for (const other of near) members.add(other.id);
  }
  return members;
}

/**
 * Whether the circuit breaker must open, and why.
 *
 * Two signs the revives are not taking: a revived session died again within {@link REVIVE_QUICK_DEATH_MS} (whatever
 * ended it, a computer restart included), or more than half of one wave died again within {@link REVIVE_WAVE_DEATH_MS}
 * of its revival (a computer restart never counts here: it ends every ferret at once and says nothing about the
 * revive). Either is read from `subjects` — the deaths seen now — against what was recorded when each was revived, so it
 * needs no event of its own.
 */
export function breakerVerdict(
  state: ReviveState,
  subjects: readonly ReviveSubject[],
  nowMs: number,
  config: WardenReviveConfig,
): ReviveBreaker | undefined {
  const open = (why: string): ReviveBreaker => ({
    openedAt: new Date(nowMs).toISOString(),
    until: new Date(nowMs + config.breakerMinutes * MINUTE_MS).toISOString(),
    why,
  });
  const diedAgain = (subject: ReviveSubject): number | undefined => {
    const record = state.sessions[subject.id];
    const revivedMs = record === undefined ? undefined : instantMs(record.revivedAt);
    const diedMs = instantMs(subject.diedAt);
    return revivedMs === undefined || diedMs === undefined || diedMs <= revivedMs ? undefined : diedMs - revivedMs;
  };
  // One ferret dying again quickly is the backoff's and the move's to handle (`revive-backoff.ts`); two or more is a storm.
  const quick = subjects.filter(
    subject =>
      (QUICK_RULE_COUNTS_RESTART || !byRestart(subject)) && (diedAgain(subject) ?? Infinity) <= REVIVE_QUICK_DEATH_MS,
  );
  if (quick.length >= QUICK_DEATHS_TO_OPEN)
    return open(`${quick.length} sessions died again within 2 minutes of being revived`);
  for (const batch of state.batches) {
    // A wave of one is one ferret: its dying again is the backoff's, not a storm.
    if (batch.ids.length < QUICK_DEATHS_TO_OPEN) continue;
    const again = diedAgainOf(batch, subjects, nowMs);
    if (again.length * 2 > batch.ids.length)
      return open(`${again.length} of the ${batch.ids.length} sessions revived together died again`);
  }
  return undefined;
}

/** A death the computer restart caused, or the boot recovery took over: it says nothing about whether a revive took. */
export const byRestart = (subject: ReviveSubject): boolean =>
  subject.cause.kind === 'reboot' || subject.recovery !== undefined;

/**
 * The members of `batch` that died within {@link REVIVE_WAVE_DEATH_MS} after it was revived, a computer restart's deaths left
 * out: the ones remembered from earlier sweeps and the ones seen now. What an older build remembered (it counted restarts
 * and had no time limit) is trusted only while the wave is still young enough for a sweep to have seen it, so a stored
 * wave that was written before cannot open the brake after an update.
 */
function diedAgainOf(batch: ReviveBatchRecord, subjects: readonly ReviveSubject[], nowMs: number): readonly string[] {
  const batchMs = instantMs(batch.at);
  if (batchMs === undefined) return [];
  const seen = subjects.flatMap(subject => {
    const diedMs = instantMs(subject.diedAt);
    return diedMs !== undefined &&
      diedMs > batchMs &&
      diedMs - batchMs <= REVIVE_WAVE_DEATH_MS &&
      !byRestart(subject) &&
      batch.ids.includes(subject.id)
      ? [subject.id]
      : [];
  });
  const remembered = nowMs - batchMs <= 2 * REVIVE_WAVE_DEATH_MS ? (batch.again ?? []) : [];
  return [...new Set([...remembered.filter(id => batch.ids.includes(id)), ...seen])];
}

/**
 * Remember, on each wave, which of its members were seen dying again (every death seen now, handled or not), so the breaker counts
 * the WHOLE wave even when its members die across several sweeps. Pure: the waves come back with the new facts and nothing else.
 */
export function noteDiedAgain(state: ReviveState, subjects: readonly ReviveSubject[], nowMs: number): ReviveState {
  let changed = false;
  const batches = state.batches.map(batch => {
    const again = diedAgainOf(batch, subjects, nowMs);
    if (again.length === (batch.again ?? []).length) return batch;
    changed = true;
    return { ...batch, again };
  });
  return changed ? { ...state, batches } : state;
}

/** One session placed in a wave. */
export interface PlannedRevive extends ReviveSubject {
  /** One-based. */
  readonly wave: number;
  /** Which death in a row this is on its login (1 is the first): the third goes to another login. */
  readonly crash: number;
  /** Move it to another login rather than start it where it was. */
  readonly move: boolean;
}

export interface RevivePlan {
  readonly waves: readonly (readonly PlannedRevive[])[];
  readonly refused: readonly { readonly subject: ReviveSubject; readonly why: ReviveRefusal }[];
  /** Deaths whose wait has not run out: not refused, not recorded; the next sweep asks again. */
  readonly waiting: readonly { readonly subject: ReviveSubject; readonly dueAt: string }[];
  /** Whether this is a fleet-wide death: the caller waits for the tmux server first. */
  readonly cascade: boolean;
}

/**
 * Whether `id` or anything above it is a session someone stopped. A parent that is NOT in the fleet is read as stopped:
 * the fleet list leaves out an ARCHIVED ferret (it left memory, its lineage stayed), and an archived ferret is a stopped one,
 * so its helper must not be auto-revived under it (supervision and spend). A lead that is gone for good reads the same.
 */
function ancestorStopped(id: string, fleet: ReadonlyMap<string, ReviveFleetEntry>): boolean {
  const seen = new Set<string>([id]);
  for (let parent = fleet.get(id)?.parent; parent !== undefined; parent = fleet.get(parent)?.parent) {
    if (seen.has(parent)) return false;
    seen.add(parent);
    const entry = fleet.get(parent);
    if (entry === undefined || entry.status === 'stopped') return true;
  }
  return false;
}

/**
 * Who is revived now, in which wave, and who is refused and why.
 *
 * Refusals are checked in a fixed order — too old, breaker open, a stopped ancestor, the hourly cap — so a session reports the
 * first reason that applies. What survives waits out its backoff (`waiting`: neither refused nor recorded; a lead that waits holds
 * its due helpers with it) and is ordered into waves of at most
 * `waveSize`: interactive sessions first (a person may be waiting), then leads, then the earliest to die; a
 * child never shares a wave with, or precedes, a lead that is itself being revived.
 *
 * In a cascade a "terminal gone" death is promoted to `tmux_crashed`: three terminals vanishing
 * together is one cause. It is an inference, so the notice says what was seen ("several terminals ended together"), not
 * that the tmux server crashed.
 */
export function planRevives(
  subjects: readonly ReviveSubject[],
  fleet: readonly ReviveFleetEntry[],
  state: ReviveState,
  nowMs: number,
  config: WardenReviveConfig,
): RevivePlan {
  const byId = new Map(fleet.map(entry => [entry.id, entry]));
  const members = cascadeMembers(subjects);
  const breakerOpen = state.breaker !== undefined && (instantMs(state.breaker.until) ?? 0) > nowMs;
  const accepted: ReviveSubject[] = [];
  const steps = new Map<string, { readonly crash: number; readonly move: boolean }>();
  const deferred: { subject: ReviveSubject; dueAt: string }[] = [];
  const refused: { subject: ReviveSubject; why: ReviveRefusal }[] = [];
  for (const raw of subjects) {
    const subject: ReviveSubject =
      raw.cause.kind === 'terminal_gone' && members.has(raw.id) ? { ...raw, cause: { kind: 'tmux_crashed' } } : raw;
    const record = state.sessions[subject.id];
    const diedMs = instantMs(subject.diedAt) ?? 0;
    const why: ReviveRefusal | undefined =
      subject.cause.kind !== 'reboot' && (subject.busyMs ?? 0) >= HELD_BUSY_CAP_MS
        ? 'held_too_long'
        : subject.cause.kind !== 'reboot' &&
            nowMs - diedMs - (subject.busyMs ?? 0) - (subject.awayMs ?? 0) - (subject.struckMs ?? 0) >
              config.windowMinutes * MINUTE_MS
          ? 'too_old'
          : breakerOpen
            ? 'breaker_open'
            : ancestorStopped(subject.id, byId)
              ? 'parent_stopped'
              : (
                    byRestart(subject)
                      ? restartsInCapWindow(record, nowMs).length >= REVIVE_RESTART_CAP
                      : revivesInCapWindow(record, nowMs).length >= REVIVE_HOURLY_CAP
                  )
                ? 'hourly_cap'
                : undefined;
    if (why !== undefined) {
      refused.push({ subject, why });
      continue;
    }
    // Allowed so far: how long it waits first (10 s, 20 s, 40 s … 5 min), and whether this is the death that moves it. A death
    // by a computer restart is no crash of the ferret's: it is always started again at once, as the first of a streak, and
    // the revive after it is not added to the streak (`revive-service.ts`), so three quick restarts never propose a move.
    const step: ReviveStep = byRestart(subject)
      ? { kind: 'revive', crash: 1 }
      : reviveStep(record, subject.login, diedMs, nowMs);
    if (step.kind === 'wait') deferred.push({ subject, dueAt: new Date(step.dueMs).toISOString() });
    else {
      accepted.push(subject);
      steps.set(subject.id, { crash: step.crash, move: step.kind === 'move' });
    }
  }

  // A lead waiting out its backoff holds back its due helpers: a child never goes before the lead it belongs to (as it never
  // shares a wave with one that is being revived). Transitive: a helper's own helpers wait with it.
  for (let held = true; held; ) {
    held = false;
    for (const index of accepted.keys()) {
      const child = accepted[index] as ReviveSubject;
      const lead = deferred.find(entry => entry.subject.id === child.parent);
      if (lead === undefined) continue;
      deferred.push({ subject: child, dueAt: lead.dueAt });
      steps.delete(child.id);
      accepted.splice(index, 1);
      held = true;
      break;
    }
  }

  const waves: readonly (readonly PlannedRevive[])[] = fleetWaves(
    accepted.map(subject => ({ ...subject, at: instantMs(subject.diedAt) ?? 0 })),
    config.waveSize,
  ).map((wave, index) =>
    wave.map(({ at: _at, ...subject }) => ({
      ...subject,
      wave: index + 1,
      ...(steps.get(subject.id) ?? { crash: 1, move: false }),
    })),
  );
  // A restart takes every terminal at once, so it waits for the terminal server like any fleet-wide death.
  return {
    waves,
    refused,
    waiting: deferred,
    cascade: accepted.some(subject => members.has(subject.id) || subject.cause.kind === 'reboot'),
  };
}
