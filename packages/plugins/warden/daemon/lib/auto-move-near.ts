/**
 * Move a ferret BEFORE its login is cut off (owner, 2026-12-09: "do 95% on weekly and 5hly or the artificial $$ limit";
 * 2026-12-24: "getting close to 5h/weekly quota, move them out").
 *
 * The rule, all of it pure but for its ports:
 *
 * - A subject is a live ferret whose login's TIGHTEST window (5 hour, week, month or key) is used at or over
 *   `autoMove.nearLimitPercent` (default 95; 100 turns it off, because at 100 the limit rule decides), read from a FRESH
 *   usage reading that is there already. No reading, a reading older than `staleAfterMs`, one from the future, or a
 *   login the pane says is cut: nobody moves (an old number can only lose room, never prove it).
 * - Only at a QUIET moment: its turn is over (`your-turn`), no program of its own runs, nothing of the owner's is open on it,
 *   nobody types in the box of a ferret the owner drives, and it was not moved `maxMovesPerHour` times within the hour. Anything else says nothing
 *   and is looked at again at the next sweep.
 * - Where to is today's rule unchanged (same model and harness, allowed logins alone, any other pair is a question to the
 *   owner, `minHeadroomPercent`), narrowed by three facts here: the target has a FRESH reading of its own, it is under the
 *   threshold itself, and it has more room than the source (two nearly full logins never trade a ferret back and forth).
 *   One move per target login per sweep: the next ferret waits for the next sweep and a fresh reading.
 * - No login with room: ONE Activity line and ONE message to the ferret's lead per login and window. Nothing is cut yet, so
 *   the owner is not asked and nothing is stopped.
 */

import type { FleetRuntimeView, WardenConfig } from './protocol.ts';
import { DEFAULT_WARDEN_STALE_AFTER_MS } from '../../contract/wire.ts';
import {
  type AutoMoveMemory,
  type AutoMoveSubject,
  isWardenWork,
  movesInLastHour,
  moveTriggers,
  runtimeNamed,
  subjectOf,
} from './auto-move.ts';
import { type PackFleetFacts, quotaOf } from './foreign.ts';
import { TRIGGER_WORDS } from './auto-move-words.ts';
import { instantMs, pacificOf, resetKey } from './time.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';
import type { WardenOwnerHoldKind } from './owner-hold.ts';

/** The share of its tightest window a login may have used before its idle ferrets are moved off it. */
const DEFAULT_NEAR_LIMIT_PERCENT = 95;

/** What a ferret's login had used when it was found near its limit. */
export interface NearLimit {
  /** Whole percent of the tightest window used (95 = 5 % left). */
  readonly usedPercent: number;
  /** Which window it is: `5h`, `week`, `month`, `key` or `tools`. */
  readonly window: string;
  /** When that window resets, as the reading gave it. */
  readonly resetsAt?: string;
}

/** `autoMove.nearLimitPercent`, or the default while a settings file or a test does not carry it. */
export function nearLimitPercentOf(autoMove: object): number {
  const value = (autoMove as { readonly nearLimitPercent?: unknown }).nearLimitPercent;
  return typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_NEAR_LIMIT_PERCENT;
}

/** A reading stamped further ahead of now than this is a clock that stepped back, not a fresh reading. */
const FUTURE_SLACK_MS = 5_000;

const WINDOW_WORDS: Readonly<Record<string, string>> = {
  '5h': 'its 5-hour limit',
  week: 'its weekly limit',
  month: 'its monthly limit',
  key: 'its spend limit',
};

/** How full a runtime's login is, from the FRESH reading the facts already carry; `undefined` when it is not one. */
export function nearReadingOf(runtime: FleetRuntimeView, facts: PackFleetFacts): NearLimit | undefined {
  const credential = facts.credentials.find(row => row.id === runtime.credential.id);
  if (credential === undefined) return undefined;
  const quota = quotaOf(credential, facts.now, facts.paneLimits?.get(runtime.credential.id), facts.staleAfterMs);
  const at = instantMs(quota.measuredAt);
  const now = instantMs(facts.now);
  if (quota.leftPercent === undefined || quota.tightest === undefined || at === undefined || now === undefined)
    return undefined;
  if (at > now + FUTURE_SLACK_MS || now - at > (facts.staleAfterMs ?? DEFAULT_WARDEN_STALE_AFTER_MS)) return undefined;
  const window = quota.windows.find(row => row.label === quota.tightest);
  return {
    usedPercent: 100 - quota.leftPercent,
    window: quota.tightest,
    ...(window?.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
  };
}

/**
 * How full the login a ferret is ON is, for the SOURCE of a move: the fresh reading, else an OLDER one that is still true. A
 * window only fills until its reset, so a reading taken earlier that said 96 % with its reset still ahead says the login is
 * at least that full now: an old number can only lose room, never gain it. A reading with no stamp, from the future, or whose
 * reset has passed proves nothing. (A TARGET needs a fresh reading: an old number is no proof of room.)
 */
export function nearSourceReadingOf(runtime: FleetRuntimeView, facts: PackFleetFacts): NearLimit | undefined {
  const fresh = nearReadingOf(runtime, facts);
  if (fresh !== undefined) return fresh;
  const credential = facts.credentials.find(row => row.id === runtime.credential.id);
  const now = instantMs(facts.now);
  const at = instantMs(credential?.usage.at ?? credential?.usage.provider?.at);
  if (credential === undefined || now === undefined || at === undefined || at > now + FUTURE_SLACK_MS) return undefined;
  const { usage } = credential;
  const windows = [
    { label: '5h', ...usage.fiveHour },
    { label: 'week', ...usage.weekly },
    ...(usage.provider?.windows ?? []),
  ];
  let best: NearLimit | undefined;
  for (const window of windows) {
    const reset = instantMs(window.resetsAt);
    if (window.usedPercent === undefined || reset === undefined || reset <= now) continue;
    if (best === undefined || window.usedPercent > best.usedPercent)
      best = { usedPercent: Math.round(window.usedPercent), window: window.label, resetsAt: window.resetsAt as string };
  }
  return best;
}

/** How old a TARGET's reading may be (owner-side reader: 90 s; the facts' own `staleAfterMs` when the owner raised it). */
const NEAR_TARGET_MAX_AGE_MS = 90_000;

/**
 * Whether this target's number is too old to move on (or has no stamp, or is from the future): `true` is a number worth asking
 * Logins for just before a move. `false` is a fresh one; `undefined` is a login the facts do not know, which nothing can ask for.
 */
export function nearNumberOld(runtime: FleetRuntimeView, facts: PackFleetFacts): boolean | undefined {
  const credential = facts.credentials.find(row => row.id === runtime.credential.id);
  const now = instantMs(facts.now);
  if (credential === undefined || now === undefined) return undefined;
  const at = instantMs(credential.usage.at ?? credential.usage.provider?.at);
  if (at === undefined || at > now + FUTURE_SLACK_MS) return true;
  return now - at > Math.max(NEAR_TARGET_MAX_AGE_MS, facts.staleAfterMs ?? 0);
}

/**
 * How full a login is as a TARGET: a reading at most {@link NEAR_TARGET_MAX_AGE_MS} old (never from the future, never without
 * a stamp), the fullest window whose reset is still ahead, and not a login the pane says is cut. An older reading, or none,
 * proves no room: no move.
 */
function nearTargetReadingOf(runtime: FleetRuntimeView, facts: PackFleetFacts): NearLimit | undefined {
  const credential = facts.credentials.find(row => row.id === runtime.credential.id);
  const now = instantMs(facts.now);
  if (credential === undefined || now === undefined || nearNumberOld(runtime, facts) !== false) return undefined;
  if (
    quotaOf(credential, facts.now, facts.paneLimits?.get(runtime.credential.id), facts.staleAfterMs).state ===
    'exhausted'
  )
    return undefined;
  const { usage } = credential;
  const windows = [
    { label: '5h', ...usage.fiveHour },
    { label: 'week', ...usage.weekly },
    ...(usage.provider?.windows ?? []),
  ];
  let best: NearLimit | undefined;
  for (const window of windows) {
    if (window.usedPercent === undefined) continue;
    const reset = instantMs(window.resetsAt);
    // A window that has reset since the reading is empty now, not full: it cannot make the login look full.
    if (reset !== undefined && reset <= now) continue;
    if (best === undefined || window.usedPercent > best.usedPercent)
      best = { usedPercent: Math.round(window.usedPercent), window: window.label };
  }
  return best;
}

/** Whether the rule is on at all: a percent under 100 and the limit trigger in the list. */
export const nearLimitOn = (config: WardenConfig): boolean =>
  nearLimitPercentOf(config.autoMove) < 100 && moveTriggers(config).has('rate_limited');

/**
 * Whether a ferret could be moved near its limit at all: live, not on a limit, not a Warden, and its turn OVER (it waits at its
 * prompt: a working or question-parked ferret is never moved at 95 percent). The sweep reads no facts when none is one.
 */
export function nearCandidate(view: WardenSessionView, taken: ReadonlySet<string>): boolean {
  const { status, turnState } = view.state;
  if (taken.has(view.config.id) || isTerminalStatus(status) || status === 'rate_limited') return false;
  return turnState === 'your-turn' && !isWardenWork(view);
}

/**
 * The ferrets to move NOW because their login is near its limit. A ferret already on a limit, ended, finished, a Warden,
 * or in the middle of a turn is not one; one already a subject of another trigger (`taken`) is left to that trigger.
 */
export function nearLimitSubjects(
  fleet: readonly WardenSessionView[],
  config: WardenConfig,
  facts: PackFleetFacts,
  taken: ReadonlySet<string>,
): readonly AutoMoveSubject[] {
  if (!nearLimitOn(config)) return [];
  const percent = nearLimitPercentOf(config.autoMove);
  return fleet.flatMap(view => {
    if (!nearCandidate(view, taken)) return [];
    const subject = subjectOf(view, 'rate_limited');
    if (subject === undefined) return [];
    const own = facts.runtimes.find(runtime => runtimeNamed(runtime, subject.agent));
    const near = own === undefined ? undefined : nearSourceReadingOf(own, facts);
    return near !== undefined && near.usedPercent >= percent ? [{ ...subject, near }] : [];
  });
}

/** Why a login is moved off: the words every notice, approval and note about this move reads under. */
export function becauseOf(subject: AutoMoveSubject): string {
  const { near } = subject;
  // A ferret that stands dead on a login a move of the Warden's landed on: that login did not start, it hit no limit.
  if (subject.struck === true) return `${subject.agent} did not start`;
  if (near === undefined) return TRIGGER_WORDS[subject.trigger](subject.agent);
  return `${subject.agent} is at ${String(near.usedPercent)}% of ${WINDOW_WORDS[near.window] ?? 'its limit'}`;
}

/**
 * What a ferret moved at rest is told when its last turn was cut after all. A turn that begins and is cut between two looks at a ferret
 * leaves it "at rest, on no limit" until the next look, and a move in that moment is a move before the limit, which says nothing.
 */
const cutAtRestNote = (from: string, to: string, because: string): string =>
  `One thing was cut after all. Ferretry's Warden was moving you from ${from} to ${to} because ${because}, and your last turn on ${from} ended without your answer. Read the end of your conversation and go on with it where it stopped; do not repeat a step that is done.`;

/** How long before the look that found it at rest a cut may stand and still be of that moment: the turn watch comes round within seconds. */
const JUST_CUT_MS = 60_000;

/** The words for a ferret moved at rest, and which cut they are for. */
export const wordsIfCut = (subject: AutoMoveSubject, to: string, because: string, lookMs: number) => ({
  note: cutAtRestNote(subject.agent, to, because),
  sinceMs: lookMs - JUST_CUT_MS,
});

/** Whether these are the words of a ferret NEAR its limit (what {@link becauseOf} says for one): a Yes carries no other record of it. */
export const nearBecause = (because: string): boolean => /^.+ is at \d+% of /u.test(because);

/** What the move needs to be at a quiet moment: the ports it reads (`WardenAutoMovePorts` has all of them). */
export interface NearQuietPorts {
  ownerHold(sessionId: string, kind?: WardenOwnerHoldKind): Promise<string | undefined>;
  blockingJobs(sessionId: string): Promise<readonly unknown[]>;
  drivenQuiet?(sessionId: string): Promise<string | undefined>;
}

/**
 * Why it is NOT a quiet moment (said to nobody: the sweep after looks again), or `undefined` when it is. Every read that
 * cannot be made is a reason not to move.
 */
export async function nearHold(
  ports: NearQuietPorts,
  subject: AutoMoveSubject,
  memory: AutoMoveMemory,
  config: WardenConfig,
  nowMs: number,
): Promise<string | undefined> {
  if (movesInLastHour(memory, subject.id, nowMs) >= config.autoMove.maxMovesPerHour)
    return 'moved as often as one hour allows';
  // A move's own look: a page only counts when it stands with the owner.
  const owner = await ports
    .ownerHold(subject.id, { pages: 'with-owner' })
    .catch(() => 'its owner hold could not be read');
  if (owner !== undefined) return owner;
  const jobs = await ports.blockingJobs(subject.id).catch(() => undefined);
  if (jobs === undefined) return 'its jobs could not be read';
  if (jobs.length > 0) return 'a program of its own is running';
  // A ferret the owner drives is moved only while nobody types in its box; no screen read is no move.
  if (subject.mode === 'auto') return undefined;
  if (ports.drivenQuiet === undefined) return 'its screen cannot be read';
  return await ports.drivenQuiet(subject.id).catch(() => 'its screen could not be read');
}

/**
 * Among the targets `nearTargets` let through, the one with the MOST room by its own near reading (the fullest window whose
 * reset is ahead), the name only breaking a tie: the spread of the other moves weighs readings only under 30 seconds old, so past
 * that every login would weigh the same and the alphabet would decide.
 */
export function pickMostRoomNear(
  candidates: readonly FleetRuntimeView[],
  facts: PackFleetFacts,
): FleetRuntimeView | undefined {
  return candidates
    .map(runtime => ({ runtime, used: nearTargetReadingOf(runtime, facts)?.usedPercent ?? 100 }))
    .toSorted((a, b) => a.used - b.used || a.runtime.name.localeCompare(b.runtime.name))[0]?.runtime;
}

/**
 * The logins a near-limit ferret may go to out of the ones today's rule found ready: each with a fresh reading of its
 * own, under the threshold, with MORE room than the source, and not already given a ferret in this sweep.
 */
export function nearTargets(
  ready: readonly FleetRuntimeView[],
  facts: PackFleetFacts,
  subject: AutoMoveSubject,
  config: WardenConfig,
  /** The logins (their credentials' ids) that were given one. */
  placed: { has(login: string): boolean },
): readonly FleetRuntimeView[] {
  const percent = nearLimitPercentOf(config.autoMove);
  const from = subject.near?.usedPercent ?? 100;
  return ready.filter(runtime => {
    if (placed.has(runtime.credential.id)) return false;
    const reading = nearTargetReadingOf(runtime, facts);
    return reading !== undefined && reading.usedPercent < percent && reading.usedPercent < from;
  });
}

/**
 * Whether ANOTHER ferret on this ferret's login already has a question to the owner open or answered No: one question per
 * login (the owner's answer holds for every ferret on it), the rest stay quiet.
 */
export const nearAsked = (memory: AutoMoveMemory, subject: AutoMoveSubject): boolean =>
  Object.entries(memory.sessions).some(([id, entry]) => id !== subject.id && entry.proposed?.from === subject.agent);

/** The one line it is said with, and the one key per login and window the lead is told under. */
export function nearNoRoomWords(
  subject: AutoMoveSubject,
  terminal?: string,
  /** A login that has room is only not marked for automatic moves (this one, or the logins that have room): say so, not "no room". */
  notMarked?: string,
  /** Every one of them has the switch on and only the hour after the notice still runs: when automatic moves begin, in words. */
  begins?: string,
): { readonly detail: string; readonly key: string } {
  const near = subject.near;
  const resetMs = instantMs(near?.resetsAt);
  const reset = resetMs === undefined ? '' : ` It resets ${pacificOf(resetMs)}.`;
  if (begins !== undefined)
    return {
      detail: `Not moved although ${becauseOf(subject)}: automatic moves begin ${begins}. Until then you can move it yourself: fy ferret move ${subject.id} -a <runtime>. Nothing is cut yet; it carries on where it is.${reset}`,
      key: `near|${subject.agent}|${near?.window ?? ''}|${resetKey(near?.resetsAt)}|hour`,
    };
  if (notMarked !== undefined)
    return {
      detail: `Not moved although ${becauseOf(subject)}: automatic moves are not allowed for ${notMarked}. Allow them in Settings, Logins, "Allow automatic moves", or move it yourself: fy ferret move ${subject.id} -a <runtime>. Nothing is cut yet; it carries on where it is.${reset}`,
      key: `near|${subject.agent}|${near?.window ?? ''}|${resetKey(near?.resetsAt)}|not-marked`,
    };
  return {
    detail: `Not moved although ${becauseOf(subject)}: no other login has room${terminal === undefined ? '' : ` (${terminal} is the terminal's own sign-in, which a move never reads)`}. Nothing is cut yet; it carries on where it is.${reset}`,
    key: `near|${subject.agent}|${near?.window ?? ''}|${resetKey(near?.resetsAt)}`,
  };
}
