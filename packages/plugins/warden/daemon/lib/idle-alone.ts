/**
 * IDLE ALONE: a ferret that works alone, whose turn is over, and that never said it is done.
 *
 * ═══ WHY ═══
 *
 * An autonomous ferret whose turn was cut off (an error of the service, a compaction) stands at `your-turn` for ever: every other
 * check reads that as a healthy ferret waiting on somebody (`waitingOnOwner`, `report-overdue.ts` sees only helpers whose lead wrote
 * after the start). Nobody is told and nothing moves.
 *
 * ═══ THE RULE ═══
 *
 * A CANDIDATE is an autonomous, running ferret, not of the Warden's own line, at `your-turn` for {@link IDLE_ALONE_MS}, with no
 * done marker, no declared wait or long work, no running program, no living helper, no open question or agenda item and no message
 * on its way. Anything unknown is "do nothing".
 *
 * It is QUIET (never pushed) when it has ANSWERED since the last input somebody else gave it — it sent its lead (or the giver of that
 * input) a message: that is the ordinary rest of a helper that reported and waits for the next order. ONE exception: its last turn
 * ended in an ERROR of the service; then the push goes out even so.
 *
 * STEP 1, once per episode: ONE push ("go on where you were, or say done, or say what you wait for"; with the error named when the
 * last turn ended in one).
 * STEP 2, {@link IDLE_ALONE_WAY_UP_MS} later, only when the push woke nothing (its turn did not end again after the push, or it
 * ended in an error again): the case goes to the way up (`WardenIdleAlonePort.wayUp`: its lead, then the next above), once.
 * Never a stop, a resume, or a ferret Sam drives.
 *
 * NO CIRCLE: the EPISODE is the last thing somebody ELSE told it (its lead, Sam, a program), not the turn. After our push nothing
 * new happens until such an input arrives. A ferret whose turn ended AFTER our push has reacted: the episode is over, there is no
 * step 2 (a plain-word answer ends it).
 * NO STORM at an update: only turns that ended after the Warden's first look count; at most {@link IDLE_ALONE_PER_MINUTE} pushes a minute, and {@link IDLE_ALONE_PER_HOUR} in all.
 * NO STORM at a COMPUTER RESTART (money: a paid turn each): the Warden's own memory says when it revived a ferret
 * (`state.revive.sessions[id].revivedAt`, kept across a daemon restart). A ferret whose last order from anybody else is OLDER than that
 * rested unreported BEFORE it was brought back: the "started again" turn is not a new silence, so it is not pushed, not taken up and not
 * a row. A new order after the revive, or a last turn that ended in an error, counts as always.
 * Every other road that starts a ferret again leaves no such memory: the core's auto-resume (also when the Warden's `take` misses its two
 * seconds or the settings cannot be read) and a restart of the computer itself. So a daemon start that came after a computer restart
 * (boot id changed, or unknown), and a ferret the core was handed (StateBootRecovery), read as brought back at the daemon's start. A
 * restart of one ferret on its own (Restart CLI) is not covered: only the hour cap holds there.
 * The hour cap does not depend on any of that: the service's own list of push instants (kept in the state document, so a restart does not
 * empty it) holds the hour to {@link IDLE_ALONE_PER_HOUR} even when every ferret answers "done" and its memory goes away.
 *
 * Pure: the fleet, the reads and the memory arrive through the arguments.
 */
import { inWardenLineage } from './detect.ts';
import type { ExchangeSend } from './report-overdue.ts';
import { isoFromMs, latestInstantMs } from './time.ts';
import { wardenTeammateToken } from './prompt.ts';
import { clipAtWord } from './protocol.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';

/** How long the turn must have been over before the ferret is a candidate. */
export const IDLE_ALONE_MS = 5 * 60_000;
/** How long after the push the case goes up, when the push woke nothing. */
export const IDLE_ALONE_WAY_UP_MS = 10 * 60_000;
/** The most pushes a minute. */
export const IDLE_ALONE_PER_MINUTE = 3;
/** The most pushes an hour, in all (counted from the memory): whatever else goes wrong, a storm costs at most this many paid turns. */
export const IDLE_ALONE_PER_HOUR = 20;
/** A program is "running" for this long after the last sign of one: unknown is never "idle". */
const PROGRAM_SEEN_MS = 10 * 60_000;
/** A send of ours is recognised in the ledger by its time, when the ledger names no sender we can tell. */
const OUR_SEND_WINDOW_MS = 90_000;

/** What the Warden remembers of one ferret's episode. */
export interface IdleAloneTold {
  /** The episode this memory is about: `<ferret>|<the instant of the last input somebody else gave it>`. */
  readonly episode: string;
  readonly pushedAt?: string;
  /** The push could not be typed: not tried again this episode. */
  readonly pushFailedAt?: string;
  /** The turn ended again after the push without an error: it reacted, so the episode is over and nothing more is said. */
  readonly closedAt?: string;
  readonly wayUpAt?: string;
  /** The way up refused: not tried again this episode. */
  readonly wayUpFailedAt?: string;
}

/** Every ferret the Warden acted on, keyed by its session id, kept while it lives. */
export type IdleAloneMemory = Readonly<Record<string, IdleAloneTold>>;

/** One candidate's cheap reads. A read that could not be made is absent from the map, and the candidate is skipped. */
export interface IdleAloneReads {
  /** What it was sent: the ledger, newest of each way. */
  readonly inbox: readonly ExchangeSend[];
  /** What its lead (or the giver of its last input) was sent: where an answer of this ferret would show. `undefined`: nobody to ask. */
  readonly giverSends?: readonly ExchangeSend[];
  /** Messages waiting in its queue. */
  readonly queued: number;
  /** Open questions and agenda items it raised. */
  readonly openItems: number;
  /** Its last turn ended in an error of the service. */
  readonly endedInError: boolean;
}

export interface IdleAloneCandidate {
  readonly child: WardenSessionView;
  /** Its lead when it is alive. */
  readonly lead?: WardenSessionView;
}

const ENDED_AT_YOUR_TURN = 'your-turn';

/** Whether a program of the ferret's was seen running lately: a command, a job keeper's child. Any evidence counts. */
const programSeen = (child: WardenSessionView, nowMs: number): boolean => {
  const { state } = child;
  if (child.hasLiveMonitor !== true && state.subprocessSince === undefined) return false;
  const seen = latestInstantMs(
    state.lastRealChildAt,
    state.lastSubprocessAt,
    state.lastFooterOnlyAt,
    state.subprocessSince,
  );
  return seen !== undefined && nowMs - seen < PROGRAM_SEEN_MS;
};

export interface IdleAloneCandidateOptions {
  /** When the Warden first looked (this daemon started watching): turns that ended before it are the resting fleet's. */
  readonly watchSinceMs: number;
}

/**
 * The ferrets worth reading the ledgers for this sweep. Everything here is a fact the session documents already hold, so the
 * ledgers are opened for a handful of ferrets, not the fleet.
 */
export function idleAloneCandidates(
  fleet: readonly WardenSessionView[],
  nowMs: number,
  options: IdleAloneCandidateOptions,
): readonly IdleAloneCandidate[] {
  const byId = new Map(fleet.map(view => [view.config.id, view]));
  const parents = new Set(
    fleet
      .filter(view => !isTerminalStatus(view.state.status) && view.config.parent !== undefined)
      .map(v => v.config.parent),
  );
  const candidates: IdleAloneCandidate[] = [];
  for (const child of fleet) {
    const { config, state } = child;
    if (config.mode !== 'auto' || config.parent === config.id) continue;
    // Running only: a ferret at its usage limit (`rate_limited`) cannot answer a push.
    if (state.status !== 'running' || state.turnState !== ENDED_AT_YOUR_TURN) continue;
    if (state.waiting !== undefined || state.working !== undefined || child.hasDoneMarker === true) continue;
    if (state.quota?.resetAt !== undefined && state.quota.resetAt > nowMs) continue;
    if (inWardenLineage(child, byId)) continue;
    const ended = latestInstantMs(state.turnStateAt);
    if (ended === undefined) continue;
    // Only a turn that ended after the Warden's first look counts (the resting fleet's turns are older), and five minutes after it.
    if (ended < options.watchSinceMs || nowMs - ended < IDLE_ALONE_MS) continue;
    if (parents.has(config.id)) continue;
    if (programSeen(child, nowMs)) continue;
    const lead = config.parent === undefined ? undefined : byId.get(config.parent);
    candidates.push({ child, ...(lead === undefined || isTerminalStatus(lead.state.status) ? {} : { lead }) });
  }
  return candidates;
}

const UNSENT = new Set(['withdrawn', 'cancelled']);

/** The send that is OURS in a ledger: from the Warden itself, or inside the window after our own push. */
const isOurs = (send: ExchangeSend, pushedMs: number | undefined): boolean => {
  if (send.from === 'warden') return true;
  if (pushedMs === undefined) return false;
  const at = Date.parse(send.acceptedAt);
  return Number.isFinite(at) && at >= pushedMs - OUR_SEND_WINDOW_MS && at <= pushedMs + OUR_SEND_WINDOW_MS;
};

/** The newest thing somebody ELSE told the ferret: its lead, Sam, a program. Never ours. */
export function lastInputOf(
  inbox: readonly ExchangeSend[],
  pushedMs: number | undefined,
): { readonly atMs: number; readonly at: string; readonly from?: string } | undefined {
  let newest: { atMs: number; at: string; from?: string } | undefined;
  for (const send of inbox) {
    // An "fyi" ("thank you, enough for tonight") asks for nothing: it is no input.
    if (UNSENT.has(send.fate) || send.label === 'fyi' || isOurs(send, pushedMs)) continue;
    const atMs = Date.parse(send.acceptedAt);
    if (!Number.isFinite(atMs)) continue;
    if (newest === undefined || atMs > newest.atMs)
      newest = { atMs, at: send.acceptedAt, ...(send.from === undefined ? {} : { from: send.from }) };
  }
  return newest;
}

/** Whether the ferret sent the giver a message after the instant: it ANSWERED. */
const answeredAfter = (giverSends: readonly ExchangeSend[], child: string, afterMs: number): boolean =>
  giverSends.some(send => send.from === child && !UNSENT.has(send.fate) && Date.parse(send.acceptedAt) > afterMs);

/** The episode: the ferret and the last thing somebody else told it (its start, when nobody told it anything). */
const idleAloneEpisode = (child: WardenSessionView, input: { readonly at: string } | undefined): string =>
  `${child.config.id}|${input?.at ?? child.state.startedAt ?? child.config.createdAt ?? 'start'}`;

/** What the Warden types to the ferret: one push, in the ferret's own words for what it can do. */
export function idleAlonePush(cli: string, endedInError: boolean, lead?: string): string {
  const start = endedInError
    ? 'an error of the service cut off your last turn.'
    : 'your turn is over, and you have not said that you are done or what you wait for.';
  // Blocked must name the way: the lead (never `signal help`: that STOPS an autonomous ferret).
  const blocked =
    lead === undefined
      ? `If you are blocked: \`${cli} signal waiting --on "<what you need>" --until 2h\`.`
      : `If you are blocked, tell your lead what you need: \`${cli} send ${lead} "<what you need>"\`.`;
  return (
    `The Warden checked on you: ${start} If there is work left, go on where you were. ` +
    `If you are done: \`${cli} signal done "<result>"\`. ` +
    `If you wait for something: \`${cli} signal waiting --on "<what>" --until <how long, like 45m>\`. ${blocked}`
  );
}

export type IdleAloneAct =
  | { readonly kind: 'push'; readonly ferret: string; readonly episode: string; readonly message: string }
  | {
      readonly kind: 'wayUp';
      readonly ferret: string;
      readonly episode: string;
      readonly lead: string;
      readonly sentence: string;
      readonly canDo: readonly string[];
    };

export interface IdleAlonePlanInput {
  readonly candidates: readonly IdleAloneCandidate[];
  /** The reads of the candidates they were made for. A candidate with no entry proves nothing this sweep. */
  readonly reads: ReadonlyMap<string, IdleAloneReads>;
  /** Every session this daemon holds, live and finished (the memory is kept while its ferret lives). */
  readonly fleet: readonly WardenSessionView[];
  readonly memory: IdleAloneMemory;
  /** Ferrets whose lead is already told about the same silence by `report_overdue` (it is the one that goes to the lead). */
  readonly overdue: ReadonlySet<string>;
  /** The Warden is on and the owner lets it nudge alone: off, nobody is pushed. */
  readonly mayPush: boolean;
  readonly cli: string;
  readonly nowMs: number;
  /** When the Warden revived each ferret it brought back (its own memory, `state.revive.sessions[id].revivedAt`). */
  readonly revivedAt: Readonly<Record<string, string>>;
  /** The instants of the pushes of the last hour that the service remembers (they survive a ferret that answered "done"). */
  readonly recentPushes: readonly number[];
  /**
   * When this daemon started, if that start came after a computer restart (or the boot could not be told): every ferret is then read as
   * brought back at that instant, whoever brought it (the Warden's revive, the core's auto-resume, a restart of its own).
   */
  readonly restartAtMs?: number | undefined;
}

/**
 * Whether this daemon start came after a computer restart: the boot id differs from the one the Warden saw last, or it saw none, or
 * either is unknown. Unknown reads as a restart: silence is the cheap mistake, a push is paid.
 */
export function afterComputerRestart(bootNow: string | undefined, bootSeen: string | undefined): boolean {
  const known = (id: string | undefined): id is string => id !== undefined && id !== '' && id !== 'unknown';
  return !known(bootNow) || !known(bootSeen) || bootNow !== bootSeen;
}

/** One ferret that is stuck NOW with no lead left to tell: a row of the one "Stuck work" item (its keeper adds the rows, this only names them). */
export interface IdleAloneRow {
  readonly key: string;
  readonly title: string;
  readonly name: string;
  readonly line: string;
  readonly since: string;
  /** The ferret that stopped: the row stands on it. */
  readonly ferret: string;
}

export interface IdleAlonePlan {
  readonly acts: readonly IdleAloneAct[];
  readonly memory: IdleAloneMemory;
  readonly rows: readonly IdleAloneRow[];
  /** A push waited because {@link IDLE_ALONE_PER_HOUR} pushes were already made in the last hour. */
  readonly heldForHour: boolean;
  /** The instants of the pushes this look decided on (the service keeps them for the hour). */
  readonly pushedAtMs: readonly number[];
}

/** How a person is told the ferret: its callsign as a reference they can click, else its title; never an id or a path. */
const callsign = (view: WardenSessionView): string =>
  view.config.teammate !== undefined
    ? wardenTeammateToken(view.config.teammate)
    : view.config.label !== undefined
      ? `"${view.config.label}"`
      : 'A ferret that works alone';

const sayAgo = (minutes: number): string =>
  minutes < 2 ? 'a minute' : minutes < 120 ? `${String(minutes)} minutes` : `${String(Math.floor(minutes / 60))} hours`;

/** What the lead reads: the ferret stands still (for Sam "stopped" means ended, and this one still runs). Three cases. */
const wayUpSentence = (view: WardenSessionView, ago: string, endedInError: boolean, endedAfterPush: boolean): string =>
  endedInError && endedAfterPush
    ? `${callsign(view)} stands still: an error of the service cut off its last turn. The Warden asked it once to go on, and the error came back.`
    : endedInError
      ? `${callsign(view)} stands still: an error of the service cut off its last turn ${ago} ago. The Warden asked it once, and it did not go on.`
      : `${callsign(view)} stands still: its turn ended ${ago} ago, and it has not said that it is done or what it waits for. The Warden asked it once, and it did not go on.`;

/** What a row of the Stuck work item says. */
const rowWords = (view: WardenSessionView, ago: string, endedInError: boolean, endedAfterPush: boolean): string =>
  endedInError && endedAfterPush
    ? `${callsign(view)} stands still: an error of the service cut off its last turn ${ago} ago, and the error came back when the Warden asked it to go on.`
    : endedInError
      ? `${callsign(view)} stands still: an error of the service cut off its last turn ${ago} ago, and it did not go on when the Warden asked.`
      : `${callsign(view)} stands still: its turn ended ${ago} ago, it has not said that it is done, and it did not go on when the Warden asked.`;

/** The choices a lead has: tell it, move it to another login, or stop it. Every command is one the CLI declares. */
const wayUpChoices = (cli: string, child: WardenSessionView): readonly string[] => [
  `Tell it what to do next: \`${cli} send ${child.config.id} "<message>"\``,
  `Move it to another login, if the error is the login's: \`${cli} ferret move ${child.config.id} -a <runtime>\` (\`${cli} recommend\` shows which has room)`,
  `Stop it, if its work is not needed any more or somebody else takes it: \`${cli} stop ${child.config.id} -r "<why>"\``,
];

export function planIdleAlone(input: IdleAlonePlanInput): IdleAlonePlan {
  const { nowMs } = input;
  const live = new Map(
    input.fleet.filter(view => !isTerminalStatus(view.state.status)).map(view => [view.config.id, view]),
  );
  const memory: Record<string, IdleAloneTold> = {};
  for (const [id, told] of Object.entries(input.memory)) if (live.has(id)) memory[id] = told;
  const acts: IdleAloneAct[] = [];
  const rows: IdleAloneRow[] = [];
  let pushesThisMinute = Object.values(memory).filter(
    told => told.pushedAt !== undefined && nowMs - Date.parse(told.pushedAt) < 60_000,
  ).length;
  // The hour's pushes: the service's own list (it outlives a ferret that answered "done"); the memory of the live ferrets is the floor
  // when that list is missing or damaged.
  const listed = input.recentPushes.filter(at => nowMs - at < 60 * 60_000).length;
  const remembered = Object.values(memory).filter(
    told => told.pushedAt !== undefined && nowMs - Date.parse(told.pushedAt) < 60 * 60_000,
  ).length;
  let pushesThisHour = Math.max(listed, remembered);
  const pushedAtMs: number[] = [];
  let heldForHour = false;
  const candidates = new Map(input.candidates.map(candidate => [candidate.child.config.id, candidate]));
  // A command that ran after our push is NO new episode (a ferret that waits looks first, then says "still waiting"): only an input of
  // somebody else is, so the same silence is never pushed twice.
  for (const [id, candidate] of candidates) {
    const reads = input.reads.get(id);
    if (reads === undefined) continue;
    const { child, lead } = candidate;
    const previous = memory[id];
    const pushedMs = previous?.pushedAt === undefined ? undefined : Date.parse(previous.pushedAt);
    const given = lastInputOf(reads.inbox, pushedMs);
    // BROUGHT BACK by the Warden: its last order is older than the revive = it rested unreported before. Nothing is said for it (an
    // error of the service, or a new order after the revive, counts as always).
    // The same after a computer restart, whoever started it again (the core's auto-resume leaves no revive memory).
    const revivedMs = Math.max(latestInstantMs(input.revivedAt[id]) ?? 0, input.restartAtMs ?? 0);
    // A ferret STARTED after that moment has no order but its brief (no send): its creation counts as its last order (never its start,
    // which a revive moves). No creation time at all = silent, as before.
    const lastOrderMs = Math.max(given?.atMs ?? 0, latestInstantMs(child.config.createdAt) ?? 0);
    if (revivedMs > 0 && lastOrderMs < revivedMs && !reads.endedInError) continue;
    const episode = idleAloneEpisode(child, given);
    // A new input is a new episode: what was remembered of the old one is let go.
    const told = previous?.episode === episode ? previous : undefined;
    if (told === undefined && previous !== undefined) delete memory[id];
    if (reads.queued > 0 || reads.openItems > 0) continue;
    const anchorMs = given?.atMs ?? latestInstantMs(child.state.startedAt, child.config.createdAt) ?? 0;
    // ANSWERED since the last input: the ordinary rest of a helper that reported. The error is the one exception.
    const answered = reads.giverSends !== undefined && answeredAfter(reads.giverSends, child.config.id, anchorMs);
    const unknownGiver = lead === undefined && reads.giverSends === undefined;
    if (!reads.endedInError && (answered || unknownGiver)) continue;
    if (told === undefined) {
      if (!input.mayPush || pushesThisMinute >= IDLE_ALONE_PER_MINUTE) continue;
      // Nothing is pushed before five minutes after the last order either: a short turn between two looks leaves the turn's own time old.
      if (given !== undefined && nowMs - given.atMs < IDLE_ALONE_MS) continue;
      if (pushesThisHour >= IDLE_ALONE_PER_HOUR) {
        heldForHour = true;
        continue;
      }
      const leadWord = lead === undefined ? undefined : (lead.config.teammate ?? lead.config.id);
      acts.push({ kind: 'push', ferret: id, episode, message: idleAlonePush(input.cli, reads.endedInError, leadWord) });
      pushesThisMinute += 1;
      pushesThisHour += 1;
      pushedAtMs.push(nowMs);
      memory[id] = { episode };
      continue;
    }
    memory[id] = told;
    if (told.pushedAt === undefined || told.closedAt !== undefined) continue;
    // The turn ended again after our push: it reacted. Over, unless that turn ended in an error again.
    const endedMs = latestInstantMs(child.state.turnStateAt);
    if (endedMs !== undefined && pushedMs !== undefined && endedMs > pushedMs && !reads.endedInError) {
      memory[id] = { ...told, closedAt: isoFromMs(nowMs) };
      continue;
    }
    if (pushedMs === undefined || nowMs - pushedMs < IDLE_ALONE_WAY_UP_MS) continue;
    const overMinutes = Math.floor((nowMs - (latestInstantMs(child.state.turnStateAt) ?? pushedMs)) / 60_000);
    // No lead left to tell: the ferret is a row of the one "Stuck work" item for as long as it stays stuck.
    if (lead === undefined) {
      rows.push({
        key: `idle:${id}`,
        title: `${clipAtWord(callsign(child), 22)} stopped and never said done`,
        name: callsign(child),
        line: rowWords(child, sayAgo(overMinutes), reads.endedInError, endedMs !== undefined && endedMs > pushedMs),
        since: child.state.turnStateAt ?? isoFromMs(pushedMs),
        ferret: id,
      });
      continue;
    }
    if (told.wayUpAt !== undefined || told.wayUpFailedAt !== undefined) continue;
    // report-overdue tells the lead of the same silence: one voice, so this case is left to it.
    if (input.overdue.has(id)) continue;
    acts.push({
      kind: 'wayUp',
      ferret: id,
      episode,
      lead: lead.config.id,
      sentence: wayUpSentence(
        child,
        sayAgo(overMinutes),
        reads.endedInError,
        endedMs !== undefined && endedMs > pushedMs,
      ),
      canDo: wayUpChoices(input.cli, child),
    });
  }
  return { acts, memory, rows, heldForHour, pushedAtMs };
}

/**
 * `report_overdue` and this rule see the same silence: when the push of this rule already went out, the nudge of that one is not typed a
 * second time. The push is written into its memory as the nudge of the parent's last message, so it goes straight on to tell the parent.
 */
type SeededOverdue = { readonly asked: string; readonly nudgedAt?: string; readonly toldParentAt?: string };

export function seedOverdueFromIdleAlone<
  S extends {
    readonly overdue?: Readonly<Record<string, SeededOverdue>>;
    readonly idleAlone?: IdleAloneMemory;
  },
>(
  state: S,
  exchanges: ReadonlyMap<string, { readonly asked?: { readonly at: string } }>,
): S & { readonly overdue?: Readonly<Record<string, SeededOverdue>> } {
  const overdue: Record<string, SeededOverdue> = { ...state.overdue };
  let changed = false;
  for (const [id, told] of Object.entries(state.idleAlone ?? {})) {
    const asked = exchanges.get(id)?.asked?.at;
    // Only a push that came AFTER the parent's last message answers it: a newer message of the lead is a new overdue episode.
    if (told.pushedAt === undefined || asked === undefined || Date.parse(told.pushedAt) <= Date.parse(asked)) continue;
    const had = overdue[id]?.asked === asked ? overdue[id] : undefined;
    const nudgedAt = had?.nudgedAt ?? told.pushedAt;
    // The lead told through the way up is told: report_overdue does not tell the same lead again.
    const toldParentAt = had?.toldParentAt ?? told.wayUpAt;
    if (had !== undefined && had.nudgedAt === nudgedAt && had.toldParentAt === toldParentAt) continue;
    overdue[id] = { ...had, asked, nudgedAt, ...(toldParentAt === undefined ? {} : { toldParentAt }) };
    changed = true;
  }
  return changed ? { ...state, overdue } : state;
}
