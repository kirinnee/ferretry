import {
  episodeOf,
  yesOverOlderNo,
  proposalEpisode,
  vetoEpisode,
  proposedFrom,
  questionAboutLogin,
  sameMemory,
  endRecord,
  parkEnded,
  settle,
  observeStay,
} from './auto-move-memory.ts';
import {
  reportEndedStop,
  reportLimitStop,
  settleEndedStops,
  settleLimitStopOf,
  settleLimitStops,
} from './auto-move-limit-stop.ts';
import { OfflineRefusedError } from './offline-guard.ts';
import { APPROVED_WAIT_MINUTES, type ApprovedWait, type ApprovedWaitsFile } from '../../contract/approved-waits.ts';
import type {
  Wave,
  Considered,
  MoveKeep,
  WardenAutoMovePorts,
  WardenAutoMoveInput,
  WardenAutoMoveResult,
} from './auto-move-ports.ts';
import type { WardenAction, WardenConfig } from './protocol.ts';
import {
  becauseOf,
  nearBecause,
  nearAsked,
  nearCandidate,
  nearHold,
  nearNumberOld,
  nearReadingOf,
  nearLimitPercentOf,
  nearLimitOn,
  nearLimitSubjects,
  nearNoRoomWords,
  nearTargets,
  pickMostRoomNear,
  wordsIfCut,
} from './auto-move-near.ts';
import { BreakPassedError, WORKING_ROUND_EVERY_MS, workingMoveNote } from './auto-move-working.ts';
import { type AgentJob, clipAtWord, type FleetRuntimeView, type PackFleetFacts } from './foreign.ts';
import {
  type AutoMoveMemory,
  type AutoMoveSessionMemory,
  type AutoMoveSubject,
  type MoveTargetTried,
  autoMoveHoldKey,
  chooseFailoverTarget,
  EMPTY_AUTO_MOVE_MEMORY,
  endKey,
  loginYesKey,
  withLoginNo,
  loginEndedSubjects,
  movedJustNow,
  movesInLastHour,
  moveTriggers,
  NO_OTHER_LOGINS,
  noFreshReading,
  parseAutoMoveMemory,
  pickSpread,
  pruneAutoMoveMemory,
  rankMoveTargets,
  isWardenWork,
  rateLimitedSubjects,
  roomWords,
  leftPercentOf,
  runtimeNamed,
  owedJobs,
  type StoppedJob,
  recordMove,
  sessionMemory,
  triedLine,
  withEnd,
  withLoginYes,
  withoutEnd,
  withoutStoppedJobs,
  withSession,
  withStoppedJobs,
  headroomRefusal,
  loginFailedNow,
  withLoginFailed,
  withoutLoginFailed,
  subjectOf,
} from './auto-move.ts';
import type { WardenMoveCandidates } from './prompt.ts';
import { dayTimeOf, instantMs, isoFromMs, pacificOf, resetKey } from './time.ts';
import { type FailedFacts, harnessFamily, NO_OTHER_LOGIN } from './auto-move-failures.ts';
import { FactsUnavailableError } from './facts-unavailable.ts';
import { drivenMayRun } from './interactive-gate.ts';
import { fitOwnerNotice } from './owner-notice.ts';
import type { WardenSessionView } from './types.ts';
import { type AllowedMove, type AskedWhy, allowedMove, askedWhy, offWhy } from './auto-move-allowed.ts';
import {
  DID_NOT_START,
  HOUR_MARK,
  type LoginChoice,
  type MoveProposal,
  SOFT_MARK,
  TAKEN_OUT,
  JUST_FAILED,
  failedMark,
  askedInTheHour,
  askedSoftly,
  bareEpisode,
  proposalKey,
  proposalOfKey,
  proposedLine,
} from './move-proposal.ts';
import { causeDetail, type LeadCause } from './lead-report.ts';
import {
  anotherLoginMayTakeIt,
  episodeKeyOf,
  failedOnto,
  failedTargets,
  hasEpisode,
  hasFailed,
  learnReset,
  readMoveLaunch,
  recordEpisode,
  MovePreflightRefusal,
  moveNeverSucceeds,
  nearRetryLater,
  refusedAtWork,
  refusedUntouched,
  retryableMoveRefusal,
  retryLater,
  retryPending,
  untriedFirst,
} from './move-retry.ts';
import {
  STICKY_REASONS,
  TRIGGER_WORDS,
  jobList,
  jobFacts,
  stayPutWords,
  HOUR_MS,
  resetFacts,
  verdictWords,
  NO_LOGIN,
  failureMessage,
  moveNote,
  notMovedWords,
  programOf,
} from './auto-move-words.ts';
import { moveCandidates } from './auto-move-candidates.ts';
import { MoveLimiter } from './move-limiter.ts';

export type {
  StoppedAgentJobs,
  MoveKeep,
  WardenAutoMovePorts,
  WardenAutoMoveInput,
  WardenAutoMoveResult,
} from './auto-move-ports.ts';

export { moveNote } from './auto-move-words.ts';

/** No login could take the ferret: a DEFINITE answer, reached only after every guard of `failover` (identity, hold, open approval). */
export class NoMoveTargetError extends Error {}

/** What the lead (else the owner's quiet list) is told about a ferret whose login ended before it ever answered. */
const noConversationWords = (login: string): string =>
  `Its login ${login} ended before its first answer, so there is nothing to move. Sign in to ${login} again, or start it again on another login.`;

/** Whether this runtime's login is the terminal's own sign-in (`store: host`), by the runtime's word or the login row's: nothing ever reads it for a move. */
const isTerminalLogin = (runtime: FleetRuntimeView, facts: PackFleetFacts): boolean =>
  runtime.credential.store === 'host' ||
  facts.credentials.find(row => row.id === runtime.credential.id)?.store === 'host';

/**
 * The terminal's own sign-in is no target, by itself or in a question: its number is never read, and a start there that opens on a sign-in screen is
 * not brought back by itself. ONE place: take this filter out to offer it again. Left empty, the ferret is "no login could take it" with one line to its lead.
 */
const withoutTerminal = (runtimes: readonly FleetRuntimeView[], facts: PackFleetFacts): readonly FleetRuntimeView[] =>
  runtimes.filter(runtime => !isTerminalLogin(runtime, facts));

/** The targets a ferret of `source` may be moved to by itself: a marked pair, never the terminal's own sign-in. Nothing here asks for a number. */
const markedPairs = (
  runtimes: readonly FleetRuntimeView[],
  facts: PackFleetFacts,
  source: string,
): readonly FleetRuntimeView[] => runtimes.filter(runtime => allowedMove(facts, source, runtime) !== undefined);

/**
 * The targets a move can use right now: a marked pair (the ferret's login and the target), never the terminal's own sign-in, and a number
 * that is there (no `noFreshReading`). One login whose read fails must not hold back the one that has a good number.
 */
const usableNow = (
  runtimes: readonly FleetRuntimeView[],
  facts: PackFleetFacts,
  source: string,
): readonly FleetRuntimeView[] =>
  markedPairs(runtimes, facts, source).filter(runtime => noFreshReading(runtime, facts) === undefined);

/**
 * What of a cause keeps its line to the lead apart from another: the lead's own dedupe holds this key, so it must carry NO sentence and no
 * number that changes from look to look ("only 3% is left", "just now", "1 min ago", a list of logins in another order), or every look is a new
 * key and the lead is told again at each, a paid turn each time. For every reason of a ferret that cannot go anywhere (`MoveRejectedWhy`,
 * `CannotMoveWhy`, every `toLead` call of this file) it is the code, and the login id or the target the reason NAMES as a field (never read out
 * of a sentence), and whether an approval was being carried out. The kind, the ferret, the logins and the episode are in the key already
 * (`causeKey`), so a new episode, a new code or another login is a new line, and the same cause at the next look is not.
 */
const leadKeyDetail = (cause: LeadCause): unknown => {
  if (cause.kind !== 'cannot_move' && cause.kind !== 'move_rejected') return causeDetail(cause);
  const why: { readonly code: string; readonly login?: string; readonly to?: string; readonly approved?: true } =
    cause.why;
  return {
    code: why.code,
    ...(why.login === undefined ? {} : { login: why.login }),
    ...(why.to === undefined ? {} : { to: why.to }),
    ...(why.approved === undefined ? {} : { approved: why.approved }),
  };
};

/** Logins is asked for a fresh number at most once a minute for the whole Warden, and once an hour for a login whose numbers said none has room. */
const NUMBERS_MIN_GAP_MS = 60_000;
const NUMBERS_NONE_AGAIN_MS = 60 * 60_000;
/** How long one ask for fresh numbers may hold the move lock: a read that is slower than this is no number. */
const NUMBERS_READ_BOUND_MS = 10_000;

/** A usage limit whose reset has already passed: the ferret is resumed, never moved. */
/** Whether any login is struck off right now: the ledger says it, and nothing else has to be read for the answer "no". */
const anyStruckNow = (memory: AutoMoveMemory, nowMs: number): boolean =>
  Object.keys(memory.loginFailed ?? {}).some(login => loginFailedNow(memory, login, nowMs));

const limitPassed = (subject: Pick<AutoMoveSubject, 'trigger' | 'resetAt'>, nowMs: number): boolean =>
  subject.trigger === 'rate_limited' && subject.resetAt !== undefined && subject.resetAt <= nowMs;

/** The reset a question about a limit was asked for: its key begins with `r<ms>`. */
const resetOfKey = (raiseKey: string | undefined): number | undefined => {
  const episode = raiseKey === undefined ? undefined : proposalOfKey(raiseKey)?.episode;
  const match = episode === undefined ? null : /^r(\d{10,})/u.exec(episode);
  return match === null ? undefined : Number(match[1]);
};

const omitWorked = (
  proposed: NonNullable<AutoMoveSessionMemory['proposed']>,
): NonNullable<AutoMoveSessionMemory['proposed']> => {
  const { workedSince: _since, ...rest } = proposed;
  return rest;
};

/** How long a ferret sent to a login counts against it, whatever its own number says yet. */
const PLACED_KEPT_MS = 10 * 60_000;
/** A login with less than this left (the default floor) has "nothing left": it takes no place on a card, and a ferret with no other is a notice. */
const NOTHING_LEFT_PERCENT = 3;

/** A pick that failed is named on the card for this long, and the card is drawn again this long after the refusal. */
const FAILED_SAID_MS = 60 * 60_000;
const FAILED_REDRAW_MS = 1_500;

/** A move marked as being made on the old login is judged only after this long: Ferrets may still be taking it up again after a restart. */
const MAKING_GRACE_MS = 5 * 60_000;
/** The reset a limit's episode names ("r<ms>", with the stay's suffix after it), or none for an hour-based one. */
const resetOfEpisode = (episode: string): number | undefined => {
  const named = /^r(\d+)/u.exec(episode)?.[1];
  return named === undefined ? undefined : Number(named);
};
/** A Yes for a login that ended lives as long as the login's own Yes (`loginYes`, forgotten after two days). */
const ENDED_LOGIN_YES_MS = 48 * 60 * 60_000;
/** A ferret at its limit that has worked on this long without the limit coming back is past it. */
const WORKED_ON_PROOF_MS = 5 * 60_000;
/**
 * What Asks reads back of a question carries no word of the login the LIMIT is on: a card drawn from where a ferret stands after a move that
 * failed keeps it (the others of that limit wait behind the card), so it is put back on what was read.
 */
function keepLimitLogin(
  approval: AutoMoveSessionMemory['proposed'],
  was: AutoMoveSessionMemory['proposed'],
): AutoMoveSessionMemory['proposed'] {
  if (approval === undefined || was === undefined || (was.askId !== undefined && was.askId !== approval.askId))
    return approval;
  // What the Warden wrote down with the question, and Asks does not know, stays with it: the login the limit is on, that it was asked AT a limit, and
  // since when its ferret has worked.
  return {
    ...approval,
    ...(approval.limitLogin === undefined && was.limitLogin !== undefined ? { limitLogin: was.limitLogin } : {}),
    ...(was.atLimit === true ? { atLimit: true as const } : {}),
    ...(approval.workedSince === undefined && was.workedSince !== undefined ? { workedSince: was.workedSince } : {}),
    ...(approval.fullUntil === undefined && was.fullUntil !== undefined ? { fullUntil: was.fullUntil } : {}),
  };
}

/** What the card drawn last for a ferret was drawn from. */
interface LastCard {
  readonly subject: AutoMoveSubject;
  readonly target: string;
  readonly because: string;
  readonly reading?: string;
  readonly why?: AskedWhy;
}

/** A ferret that works: the only statuses that count as proof that its limit is over. */
const WORKING_STATUSES: ReadonlySet<string> = new Set(['running', 'thinking', 'tool_running']);

/** How long the next question says that an earlier Yes ran out. */
const RAN_OUT_SAID_MS = 24 * 60 * 60_000;

/**
 * A ferret the owner drives is gone on for only this long AFTER its limit reset: Claude goes on by itself some time after a reset (often within
 * thirty seconds, one real run still showed "Continuing shortly" at +62 s), and the Warden never types over that. Only a ferret that still
 * reads `rate_limited` after this, and whose own Claude does not say it is waiting to go on (see {@link DRIVEN_GO_ON_OWN_WAIT_MS}), was cut
 * by the limit and did not go on.
 */
const DRIVEN_GO_ON_GRACE_MS = 60_000;
/**
 * How long a ferret whose own Claude still WAITS to go on by itself (its newest word is "set to continue automatically", written by the SAME
 * launch) is given: it can still be waiting a minute after the reset, and a message then would come on top of its own going on. Five minutes
 * after the reset, with no new turn, one message.
 */
const DRIVEN_GO_ON_OWN_WAIT_MS = 5 * 60_000;

/** Whether the Warden may continue this ferret by itself at its reset: an automatic one, or a driven one the table lets run. */
const goesOnAlone = (mode: string, config: WardenConfig): boolean =>
  config.mayActAlone.resume && (mode === 'auto' || drivenMayRun('go-on-at-reset', 'interactive'));

/** The ferret's move counted in the hour, and nothing else of its entry changed (`recordMove` also ends what it waited or was held for). */
const withMove = (memory: AutoMoveMemory, sessionId: string, atMs: number): AutoMoveMemory =>
  withSession(memory, sessionId, entry => ({
    ...entry,
    moves: [...entry.moves.filter(at => atMs - (instantMs(at) ?? 0) < HOUR_MS), isoFromMs(atMs)],
  }));

/** The same without ONE count made at `at` (the last such), everything else of the entry as it is. */
const withoutMove = (memory: AutoMoveMemory, sessionId: string, at: string): AutoMoveMemory =>
  withSession(memory, sessionId, entry => {
    // No such count (-1) takes nothing out.
    const place = entry.moves.lastIndexOf(at);
    return { ...entry, moves: entry.moves.filter((_each, index) => index !== place) };
  });

/**
 * What this carry-out answers is written by its caller over the whole ledger, so the answer must hold what is stored NOW for every
 * OTHER ferret (never a copy taken before the move): only this ferret's own entry comes from the one this carry-out worked on.
 */
const ownEntryOn = (stored: AutoMoveMemory, own: AutoMoveMemory, sessionId: string): AutoMoveMemory =>
  withSession(stored, sessionId, () => sessionMemory(own, sessionId));

/** What the live gate says of a move about to be made: hold it, ask the owner, or make it. */
type FinalGate =
  | { readonly kind: 'hold'; readonly why: string; readonly owner?: true }
  | {
      readonly kind: 'propose';
      readonly target: FleetRuntimeView;
      readonly reading?: string;
      readonly why?: AskedWhy;
    }
  | {
      readonly kind: 'move';
      readonly target: FleetRuntimeView;
      readonly keep: MoveKeep;
      readonly allowed?: AllowedMove;
    };

/**
 * Whether a refused move is a DEFINITE answer that it was not made: the internet was down at the call, or Ferrets answered with its own
 * typed refusal (including a relaunch that failed: the ferret is then not on the new login). Anything else — a time-out, a thrown error
 * of unknown origin — may have been made, and its count stays.
 */
const nothingMoved = (error: unknown): boolean =>
  error instanceof OfflineRefusedError || error instanceof MovePreflightRefusal;

export class WardenAutoMoveService {
  /**
   * The one lock every move runs under — a sweep's and a budget stop's alike. The ledger is read and written only
   * inside it, so the hourly cap counts every move however the two paths interleave, and a ferret is never
   * considered by both at once.
   */
  private lock: Promise<unknown> = Promise.resolve();

  /** Whether this outage of the facts is already journalled: one line per outage, cleared by the first good read. */
  private unavailableJournalled = false;

  /** The near-limit "no login has room" lines already said, by login and window: a new turn does not say it again. */
  private readonly nearTold = new Set<string>();
  /** When Logins was last asked for a number (the whole Warden: once a minute), and when a login's ask found no room (once an hour). */
  private lastNumbersMs = 0;
  private readonly numbersFoundNone = new Map<string, { readonly at: number; readonly reset: number | undefined }>();

  /** The logins a near-limit ferret was already moved to in this look: one per login, the rest wait for the next look's fresh reading. */
  private readonly nearPlaced = { has: (login: string): boolean => this.limiter.placed(login) >= 1 };

  /**
   * What ONE look may move and ask: at most three ferrets moved for a usage limit, one question per source login (an ended login too), the same
   * trigger and for the first look after a start. Only ever touched under {@link lock}.
   */
  private readonly limiter = new MoveLimiter();

  /** The logins a driven ferret was gone on for in this look: one per login, the rest are told in the next look (never all in one second). */
  private readonly wentOn = new Set<string>();
  /**
   * The launch each ferret was on when THIS reset was first seen waiting (this run only: an unknown one is taken as the same launch). It is kept
   * with its reset: a later limit is a new entry, and it is dropped when the reset is used.
   */
  private readonly waitingLaunch = new Map<string, { readonly reset: string; readonly launch: string }>();

  /** The facts one look reads ONCE for every ferret at a usage limit, and how many of them each login (its credential's id) was given so far. */
  private lookFacts: PackFleetFacts | undefined;
  private readonly lookPlaced = new Map<string, number>();
  private returned = 0;
  /** The ferrets that stand dead on a login struck off, by the login's credential id: the first is named in the owner's item, the others counted. */
  /** The logins whose own item was closed because a question "Move X to Y?" stands for a ferret on them, and how many times it came back. */
  private readonly itemHidden = new Map<string, number>();
  private readonly waitingOnStruck = new Map<
    string,
    {
      readonly first: string;
      readonly firstId: string;
      /** The ferrets that waited at the last whole look (less the ones that have gone on since), and the ones found waiting at this look. */
      ids: Set<string>;
      seen: Set<string>;
      readonly untilMs: number;
      lookMs: number;
      /** What the item was last raised with (who is named, how many more), so that the same words are not raised twice. */
      told: string;
      /** The ferret the item names has gone on: the item says so, and no more that it has stopped. */
      firstGone: boolean;
      /** How many times the item came back after a question closed it (it is another member of the list each time). */
      again: number;
    }
  >();
  /** The ferrets this look found at a limit: an open question about one that is not among them is moot. */
  private lookSubjects: ReadonlySet<string> = new Set();
  /** How many ferrets stand on each ended login this look: the number the one question says. */
  private lookEnded: ReadonlyMap<string, number> = new Map();
  /** The Yes that ran out, by ferret, as this look read them: the next question about the same episode is a new one. Empty outside a look. */
  private lookRanOut: ApprovedWaitsFile['ranOut'] = {};
  /** Whether the file of waiting Yes could not be read (one line in the journal per fault, not one per look). */
  private waitsUnread = false;
  /** How many ferrets stand at a limit (or near it) on each login this look: the question about one says how many others wait behind it. Empty outside a look. */
  private lookAtLimit: ReadonlyMap<string, number> = new Map();
  /** The logins (their credentials' ids) ferrets were moved to in the last ten minutes: a login's own number moves later than the ferrets do. */
  private placedLog: { readonly at: number; readonly login: string }[] = [];

  constructor(private readonly ports: WardenAutoMovePorts) {}

  /** One sweep's moves: every ferret sitting on a usage limit, when that is a trigger. */
  async run(input: WardenAutoMoveInput): Promise<WardenAutoMoveResult> {
    const { fleet, config, nowMs } = input;
    const limited = rateLimitedSubjects(fleet, config);
    const live = new Set(fleet.map(view => view.config.id));
    // Moves between logins are switched off: the ferrets that stand still at a usage limit wait where they are, and the ONE list of waiting
    // ferrets says so (their line there is the only thing the owner reads of them), for as long as they wait.
    // The owner's list of waiting ferrets never names a ferret that works: at every look of a Warden that is on, moves on or off.
    if (config.enabled) await this.dropWorkingWaiters(fleet);
    if (config.enabled && !config.autoMove.enabled)
      await this.exclusive(async () => await this.listWaitingAtLimit(fleet, config, nowMs));
    // The Warden is off altogether: nothing here moves or resumes a ferret, so the list of waiting ferrets is closed.
    else if (!config.enabled) await this.closeWaitingList();
    const result = await this.exclusive(async () => {
      this.limiter.begin();
      this.lookFacts = undefined;
      this.placedLog = this.placedLog.filter(placed => nowMs - placed.at < PLACED_KEPT_MS);
      this.lookPlaced.clear();
      this.wentOn.clear();
      for (const placed of this.placedLog)
        this.lookPlaced.set(placed.login, (this.lookPlaced.get(placed.login) ?? 0) + 1);
      const stored = await this.load();
      // A login left alone for an hour whose hour is over: the owner's item for it closes (the ledger forgets it at its next write).
      for (const login of Object.keys(stored.loginFailed ?? {}))
        if (!loginFailedNow(stored, login, nowMs)) {
          this.waitingOnStruck.delete(login);
          this.itemHidden.delete(login);
          await this.ports.loginBroken
            ?.clear(login, 'The hour the Warden left it alone is over.')
            .catch(() => undefined);
        }
      await this.settleLoginItems(stored, nowMs);
      // A sweep snapshot never establishes a departure or discards an owner veto.
      const loginOf = new Map<string, string | undefined>();
      for (const view of fleet) {
        try {
          loginOf.set(view.config.id, await this.ports.agentOf(view.config.id));
        } catch {
          /* An unreadable live login cannot change its stay. */
        }
      }
      const read = stored;
      const opened = await this.openWave(config, read);
      // An ended login wins over a limit: the ferret is moved for the stronger reason, once.
      const ended = opened.wave === undefined ? [] : loginEndedSubjects(fleet, config, opened.wave.facts);
      const endedIds = new Set(ended.map(subject => subject.id));
      const earlier = [...ended, ...limited.filter(subject => !endedIds.has(subject.id))];
      const near = nearLimitOn(config) ? await this.nearSubjects(fleet, config, opened.wave, earlier) : [];
      const subjects = [...earlier, ...near];
      this.lookSubjects = new Set(subjects.map(each => each.id));
      const standing = new Map<string, number>();
      for (const each of ended) standing.set(each.agent, (standing.get(each.agent) ?? 0) + 1);
      this.lookEnded = standing;
      const atLimit = new Map<string, number>();
      for (const each of subjects)
        if (each.trigger !== 'login_ended') atLimit.set(each.agent, (atLimit.get(each.agent) ?? 0) + 1);
      this.lookAtLimit = atLimit;
      this.lastAtLimit = atLimit;
      // The owner's No to the question about an ended login is kept for the login and its end BEFORE anything is pruned: the ferret it was
      // asked about may have stopped since, and its own memory goes with it.
      const known = await this.rememberNo(read, opened.wave, nowMs);
      // Moves switched off: the ferrets that stand at a limit are no subject of a move, yet the list of waiting ferrets keeps the episode of each
      // in the ledger (its key must not change at every look, or a line the owner closed comes back), so they stand for the settle.
      const waitingOff =
        config.enabled && !config.autoMove.enabled
          ? fleet.flatMap(view => {
              if (view.state.status !== 'rate_limited' || isWardenWork(view)) return [];
              const subject = subjectOf(view, 'rate_limited');
              return subject === undefined || subjects.some(each => each.id === subject.id) ? [] : [subject];
            })
          : [];
      let memory = pruneAutoMoveMemory(
        settle(known, [...subjects, ...waitingOff], opened.unread, loginOf, nowMs),
        live,
        nowMs,
      );
      memory = await settleLimitStops(this.ports.stops, read, memory);
      await settleEndedStops(this.ports.stops, read, memory);
      if (opened.wave !== undefined) memory = await this.closeIntents(memory);
      if (!sameMemory(memory, stored)) await this.ports.ledger.write(memory);
      const actions: WardenAction[] = [];
      const moved = new Set<string>();
      const resumed = new Set<string>();
      // The owner's Yes that waits for background jobs: carried on first, and the ferrets it holds are left alone by every road below.
      // A ferret that stands dead after a move that landed and failed has its card drawn here if the first try missed (or Ferretry started again).
      const pending = Object.entries(memory.sessions).filter(([, each]) => each.landed !== undefined);
      if (pending.length > 0) {
        for (const [id] of pending) await this.drawLanded(id, config, nowMs);
        memory = await this.load();
      }
      memory = await this.redrawWhenFilled(memory, fleet, config, nowMs);
      const waits = await this.continueWaits(await this.waitsNow(), subjects, fleet, config, nowMs, memory);
      memory = waits.memory;
      actions.push(...waits.actions);
      for (const id of waits.moved) moved.add(id);
      for (const subject of subjects) {
        if (waits.waiting.has(subject.id)) continue;
        // A look that already moved its three leaves the rest for the next look, unmarked (a limit whose reset has passed is no move at all).
        if (subject.trigger === 'rate_limited' && !limitPassed(subject, nowMs) && !this.limiter.room()) continue;
        const result = await this.guarded(subject, config, memory, nowMs, opened.wave);
        // Written after each ferret, not at the end: a daemon that dies mid-run has already counted the moves made.
        if (!sameMemory(result.memory, memory))
          await this.ports.ledger.write(result.memory, result.action === undefined ? [] : [result.action]);
        memory = result.memory;
        if (result.action !== undefined) actions.push(result.action);
        if (result.moved) moved.add(subject.id);
        if (subject.trigger === 'login_ended') {
          // Whatever kept it on the dead login (cap, owner hold, jobs, a refused move), it is PARKED, so `restoreParked`
          // resumes it once the login is signed in again. It never waits for a usage-limit reset: it cannot run until then.
          const parked = parkEnded(subject, memory, nowMs);
          if (!sameMemory(parked, memory)) await this.ports.ledger.write(parked);
          memory = parked;
          continue;
        }
        // Nowhere to go (or held): the ferret waits where it is, and carries on by itself once its limit has reset.
        // Near its limit is not at it: nothing to wait out and nothing to resume.
        if (subject.near !== undefined) continue;
        const wake = await this.resumeAtReset(subject, config, memory, nowMs);
        if (!sameMemory(wake.memory, memory)) await this.ports.ledger.write(wake.memory);
        memory = wake.memory;
        if (wake.action !== undefined) actions.push(wake.action);
        if (wake.resumed) resumed.add(subject.id);
      }
      // The question about a limit closes by itself once its ferret works again; it needs no reading of the logins.
      const gone = await this.withdrawWorking(fleet, memory, nowMs);
      if (!sameMemory(gone, memory)) await this.ports.ledger.write(gone);
      memory = gone;
      if (opened.wave !== undefined) {
        const closed = await this.withdrawSignedIn(opened.wave, memory, nowMs);
        if (!sameMemory(closed, memory)) await this.ports.ledger.write(closed);
        memory = closed;
        const back = await this.restoreParked(opened.wave, config, memory, fleet, nowMs);
        await settleEndedStops(this.ports.stops, memory, back.memory);
        if (!sameMemory(back.memory, memory)) await this.ports.ledger.write(back.memory);
        actions.push(...back.actions);
        for (const id of back.resumed) resumed.add(id);
      }
      this.lookAtLimit = new Map();
      this.lookRanOut = {};
      return { actions, moved, resumed };
    });
    // After every run, so a ferret since moved, stopped or gone leaves the list of ferrets the Warden could not move.
    try {
      await this.ports.settled?.();
    } catch {
      // The list is a courtesy; a sweep never fails over it.
    }
    return result;
  }

  /**
   * The fresh read a wave of `login_ended` moves is made from — only when that trigger is on, or a ferret is parked waiting
   * for its login. Logins that cannot answer is a RETRYABLE miss: nothing moves on unknown facts, the sweep after tries again,
   * and what was held for an ended login is kept (`unread`) so the owner is not told twice.
   */
  private async openWave(
    config: WardenConfig,
    memory: AutoMoveMemory,
  ): Promise<{ readonly wave?: Wave; readonly unread: boolean }> {
    const parked = Object.values(memory.ends ?? {}).some(end => end.phase === 'parked');
    if (!moveTriggers(config).has('login_ended') && !parked) return { unread: false };
    try {
      const facts = await this.ports.facts();
      this.unavailableJournalled = false;
      this.lookFacts = facts;
      return { wave: { facts, placed: this.lookPlaced }, unread: false };
    } catch (error) {
      if (!this.unavailableJournalled) {
        this.unavailableJournalled = true;
        this.ports.journal.record('fleet.warden_auto_move_unavailable', { message: failureMessage(error) });
      }
      return { unread: true };
    }
  }

  /**
   * A crash between the two phases: an `intent` whose ferret is no longer on the login it was on was moved (the move landed,
   * its `done` did not) and is closed; one that is gone is forgotten; one still on the dead login stays, and the loop below
   * does it again to the recorded target. A ferret that cannot be read stays as it is until it can.
   */
  private async closeIntents(memory: AutoMoveMemory): Promise<AutoMoveMemory> {
    let next = memory;
    for (const [key, end] of Object.entries(memory.ends ?? {})) {
      if (end.phase !== 'intent') continue;
      try {
        const now = await this.ports.agentOf(end.ferret);
        if (now === undefined) next = withoutEnd(next, key);
        else if (now !== end.agent) next = withEnd(next, key, { ...end, phase: 'done' });
      } catch {
        // Unreadable now: read again next sweep.
      }
    }
    return next;
  }

  /**
   * Ferrets left where they were because their login ended (or no login to take them) carry on by
   * themselves once that login is signed in again: the guarded resume, only where `mayActAlone.resume` allows, never into
   * the owner's own terminal and never under something of theirs. A login that ended AGAIN since (a later sign-in) ends this
   * episode; the new one parks afresh.
   */
  /** Every owner No on a ferret of an ended login, kept by login and end (the sign-in counter the login reads now). */
  private async rememberNo(memory: AutoMoveMemory, wave: Wave | undefined, nowMs: number): Promise<AutoMoveMemory> {
    let next = memory;
    // At a usage limit: the No is kept for the login and the limit it was GIVEN for, whether or not the ferret it was asked about still stands
    // there: it may have stopped since, and its own row goes with it at the prune. A row stays while its ferret sits on the login, also over the
    // reset, so the row alone does not say which limit the owner answered: its raise key does (the row Asks reports, else the kept one).
    for (const [id, session] of Object.entries(memory.sessions)) {
      const asked = session.proposed;
      if (asked?.trigger !== 'rate_limited') continue;
      let rejected = asked.rejected === true;
      let row = asked;
      if (!rejected) {
        try {
          const seen = await this.ports.approvals(id, asked.from, 0);
          rejected = seen.rejected;
          if (seen.approval !== undefined) row = seen.approval;
        } catch {
          rejected = false;
        }
      }
      if (!rejected) continue;
      // No key: nothing is written for the login (the ferret's own No holds as before).
      const given = proposalOfKey(row.raiseKey)?.episode;
      if (given !== undefined) next = withLoginNo(next, loginYesKey(asked.from, bareEpisode(given)), nowMs);
    }
    for (const [id, session] of wave === undefined ? [] : Object.entries(memory.sessions)) {
      const asked = session.proposed;
      if (wave === undefined || asked?.trigger !== 'login_ended') continue;
      // The No may not be in the ferret's memory yet (it is read into it later in the look): Asks is read here, for the one ferret asked about.
      let rejected = asked.rejected === true;
      if (!rejected) {
        try {
          rejected = (await this.ports.approvals(id, asked.from, 0)).rejected;
        } catch {
          rejected = false;
        }
      }
      if (!rejected) continue;
      const own = wave.facts.runtimes.find(runtime => runtimeNamed(runtime, asked.from));
      const ended = wave.facts.credentials.find(credential => credential.id === own?.credential.id)?.ended;
      if (ended === undefined) continue;
      // The No belongs to the end it was asked in: its raise key names the sign-in; failing that, it was asked after this end began.
      const episode = proposalOfKey(asked.raiseKey)?.episode;
      const current =
        episode !== undefined
          ? episode.startsWith(`e${String(ended.signIn)}`)
          : (instantMs(asked.at) ?? 0) >= (instantMs(ended.since) ?? 0);
      if (current) next = withLoginNo(next, loginYesKey(asked.from, `e${String(ended.signIn)}`), nowMs);
    }
    return next;
  }

  /**
   * The ONE question for an ended login closes by itself when the login works again before the owner answered: nothing is left to move,
   * and the same question must not stand for an hour. A question already answered (Yes made the move, No is held) is never touched.
   */
  private async withdrawSignedIn(wave: Wave, memory: AutoMoveMemory, nowMs: number): Promise<AutoMoveMemory> {
    let next = memory;
    for (const [id, session] of Object.entries(memory.sessions)) {
      const asked = session.proposed;
      if (asked?.trigger !== 'login_ended' || asked.rejected === true) continue;
      const own = wave.facts.runtimes.find(runtime => runtimeNamed(runtime, asked.from));
      const login = wave.facts.credentials.find(credential => credential.id === own?.credential.id);
      if (login === undefined || login.ended !== undefined) continue;
      try {
        await this.ports.withdraw?.(id, asked.from);
      } catch {
        continue;
      }
      // The next question of this ferret has an episode of its own (the stay's start is in it): were the login to read ended again with the same
      // sign-in counter, Asks would otherwise answer the new raise with the closed item and the owner would never be asked.
      next = withSession(next, id, current => {
        const { proposed: _closed, ...rest } = current;
        return { ...rest, stay: { from: asked.from, since: isoFromMs(nowMs) } };
      });
    }
    return next;
  }

  /**
   * The question about a LIMIT closes by itself when its ferret is no longer at a limit (the limit reset and it was started again): nothing is left to move. What an
   * owner answered in that very moment stays (the question is read again after it is taken back), and the card drawn after a move failed is never touched here.
   */
  private async withdrawWorking(
    fleet: readonly WardenSessionView[],
    memory: AutoMoveMemory,
    nowMs: number,
  ): Promise<AutoMoveMemory> {
    if (this.ports.withdraw === undefined) return memory;
    let next = memory;
    for (const [id, session] of Object.entries(memory.sessions)) {
      const asked = session.proposed;
      // Only a question asked AT a limit (its words say so; one for a ferret that is only NEAR its limit stays as it was, and so does one that says nothing).
      if (
        asked === undefined ||
        asked.rejected === true ||
        asked.trigger !== 'rate_limited' ||
        asked.limitLogin !== undefined ||
        asked.atLimit !== true
      )
        continue;
      const view = fleet.find(each => each.config.id === id);
      if (view === undefined) continue;
      // It reads "at its limit" again (a job ended and the limit answered): the proof of work starts over, and the question stays.
      if (view.state.status === 'rate_limited') {
        if (asked.workedSince !== undefined)
          next = withSession(next, id, current =>
            current.proposed === undefined ? current : { ...current, proposed: omitWorked(current.proposed) },
          );
        continue;
      }
      if ((await this.ports.agentOf(id).catch(() => undefined)) !== asked.from) continue;
      // The limit is over by its reset (read from the question's own key), or by five minutes of work: a ferret at its limit reads "running" for some
      // seconds after a job ends, and a question the owner is reading must not go and come back as a new one.
      const resetAt = resetOfKey(asked.raiseKey);
      if (resetAt === undefined || resetAt > nowMs) {
        // Only the five minutes ask for work: a ferret that is stopped or waits for a person proves nothing (its reset has not passed), and starts the proof over.
        if (!WORKING_STATUSES.has(view.state.status)) {
          if (asked.workedSince !== undefined)
            next = withSession(next, id, current =>
              current.proposed === undefined ? current : { ...current, proposed: omitWorked(current.proposed) },
            );
          continue;
        }
        const since = asked.workedSince === undefined ? undefined : instantMs(asked.workedSince);
        if (since === undefined) {
          next = withSession(next, id, current => ({
            ...current,
            proposed: { ...asked, workedSince: isoFromMs(nowMs) },
          }));
          continue;
        }
        if (nowMs - since < WORKED_ON_PROOF_MS) continue;
      }
      await this.ports.withdraw(id, asked.from, asked.askId).catch(() => undefined);
      const seen = await this.ports.approvals(id, asked.from, 0, asked.askId).catch(() => undefined);
      if (seen === undefined) continue;
      if (seen.approval !== undefined) {
        const kept = seen.approval;
        next = withSession(next, id, current => ({ ...current, proposed: keepLimitLogin(kept, current.proposed) }));
        continue;
      }
      if (seen.open > 0 || seen.answeredYes !== undefined) continue;
      next = withSession(next, id, current => {
        const { proposed: _closed, ...rest } = current;
        return { ...rest, stay: { from: asked.from, since: isoFromMs(nowMs) } };
      });
    }
    return next;
  }

  private async restoreParked(
    wave: Wave,
    config: WardenConfig,
    memory: AutoMoveMemory,
    fleet: readonly WardenSessionView[],
    nowMs: number,
  ): Promise<{
    readonly memory: AutoMoveMemory;
    readonly actions: readonly WardenAction[];
    readonly resumed: ReadonlySet<string>;
  }> {
    let next = memory;
    const actions: WardenAction[] = [];
    const resumed = new Set<string>();
    for (const [key, end] of Object.entries(memory.ends ?? {})) {
      if (end.phase !== 'parked') continue;
      const login = wave.facts.credentials.find(credential => credential.id === end.login);
      if (login === undefined) continue;
      if (login.ended !== undefined) {
        if (login.ended.signIn > end.signIn) next = withoutEnd(next, key);
        continue;
      }
      const view = fleet.find(candidate => candidate.config.id === end.ferret);
      try {
        if (
          view === undefined ||
          (await this.ports.agentOf(end.ferret)) !== end.agent ||
          view.config.mode === 'interactive'
        ) {
          next = withoutEnd(next, key);
          continue;
        }
        if (!config.mayActAlone.resume || (await this.holdNow(end.ferret)) !== undefined) continue;
        const base = {
          at: isoFromMs(nowMs),
          sessionId: end.ferret,
          action: 'resume' as const,
          by: 'warden' as const,
          actor: 'auto' as const,
          fromAgent: end.agent,
        };
        next = withoutEnd(next, key);
        try {
          await this.ports.resume(
            end.ferret,
            `Ferretry's Warden: ${end.agent} is signed in again.${notMovedWords(owedJobs(next, end.ferret))} Re-read your last turn, then continue from where you stopped.`,
          );
          next = withoutStoppedJobs(next, end.ferret);
        } catch (error) {
          const detail = `Tried to resume it because ${end.agent} is signed in again, and it did not start: ${failureMessage(error)}.`;
          await this.toLead(
            end.ferret,
            `${key}:resume`,
            {
              kind: 'cannot_move',
              from: end.agent,
              because: `${end.agent} was signed in again`,
              why: { code: 'resume_refused', reason: failureMessage(error) },
            },
            true,
          );
          actions.push({ ...base, outcome: 'failed', detail });
          continue;
        }
        this.ports.journal.record('fleet.warden_auto_resumed', { sessionId: end.ferret, agent: end.agent });
        actions.push({ ...base, outcome: 'done', detail: `Resumed it on its own: ${end.agent} is signed in again.` });
        resumed.add(end.ferret);
      } catch (error) {
        this.ports.journal.record('fleet.warden_auto_move_failed', {
          sessionId: end.ferret,
          message: failureMessage(error),
        });
      }
    }
    return { memory: next, actions, resumed };
  }

  /**
   * A ferret whose limit has reset and that is still waiting is resumed — a rule, not a verdict, so it needs no Jev
   * and spends nothing. Once per reset ({@link AutoMoveSessionMemory.resumed}), only where the owner lets the Warden
   * resume alone, and never under something of the owner's.
   */
  private async resumeAtReset(
    subject: AutoMoveSubject,
    config: WardenConfig,
    memory: AutoMoveMemory,
    nowMs: number,
  ): Promise<{ readonly memory: AutoMoveMemory; readonly action?: WardenAction; readonly resumed: boolean }> {
    const { resetAt } = subject;
    const none = { memory, resumed: false };
    // A ferret the owner drives is gone on only where the table says so (`go-on-at-reset`) and only by ONE message, never a start.
    const driven = subject.mode === 'interactive';
    if (driven && !drivenMayRun('go-on-at-reset', subject.mode)) return none;
    if (resetAt === undefined || !config.mayActAlone.resume) return none;
    const reset = isoFromMs(resetAt);
    if (resetAt > nowMs) {
      // Still waiting: remember for which reset, so the ferret is found again when Ferrets stops showing its limit.
      if (driven && this.ports.launchKeyOf !== undefined && this.waitingLaunch.get(subject.id)?.reset !== reset) {
        const launch = await this.ports.launchKeyOf(subject.id).catch(() => undefined);
        if (launch !== undefined) this.waitingLaunch.set(subject.id, { reset, launch });
        else this.waitingLaunch.delete(subject.id);
      }
      if (sessionMemory(memory, subject.id).waiting === reset) return none;
      return { memory: withSession(memory, subject.id, entry => ({ ...entry, waiting: reset })), resumed: false };
    }
    if (sessionMemory(memory, subject.id).resumed === reset) return none;
    // Claude's own continuation comes first: only a ferret still cut by the limit a minute after the reset is gone on for.
    if (driven && nowMs < resetAt + DRIVEN_GO_ON_GRACE_MS) return none;
    try {
      if ((await this.ports.agentOf(subject.id)) !== subject.agent) return none;
      if ((await this.holdNow(subject.id)) !== undefined) return none;
      // Many ferrets on one login: one in this look, the next the look after.
      if (driven && this.wentOn.has(subject.agent)) return none;
      if (driven && (this.ports.say === undefined || this.ports.movedSince === undefined)) return none;
      let next = withSession(memory, subject.id, entry => ({ ...entry, resumed: reset }));
      if (driven) {
        // "Still limited" proves nothing: Claude may have gone on and finished between two looks, or while the daemon was down over the
        // reset. Anything in the transcript after the reset (Claude's or the owner's) = it has moved: nothing is sent, the reset counts as
        // used. An end that cannot be read = nothing now, tried again at the next look.
        const seen = await this.ports.movedSince?.(subject.id, resetAt);
        if (seen === 'unread' || seen === undefined) return none;
        // The person pressed Esc on "Continuing automatically": nothing is typed for this limit, ever; the reset counts as used.
        if (seen === 'moved' || seen === 'cancelled') {
          this.waitingLaunch.delete(subject.id);
          return { memory: next, resumed: false };
        }
        // Claude's own "set to continue automatically" still stands: it does it itself, so nothing is typed before five minutes after the reset, and
        // then only if no new turn came (the next look reads `moved`). A ferret STARTED AGAIN since it was seen waiting (a restart while limited) has
        // no wait of its own to give: as before, a minute after the reset. A launch not known is taken as the same one.
        if (seen === 'waiting' && nowMs < resetAt + DRIVEN_GO_ON_OWN_WAIT_MS) {
          const entry = this.waitingLaunch.get(subject.id);
          // Only the launch seen for THIS reset counts; one seen for another limit says nothing of this one.
          const was = entry?.reset === reset ? entry.launch : undefined;
          const now = await this.ports.launchKeyOf?.(subject.id).catch(() => undefined);
          if (was === undefined || now === undefined || was === now) return none;
        }
      }
      const base = {
        at: isoFromMs(nowMs),
        sessionId: subject.id,
        action: 'resume' as const,
        by: 'warden' as const,
        actor: 'auto' as const,
        fromAgent: subject.agent,
      };
      // The reset is used from here on: the launch seen for it is no longer needed.
      this.waitingLaunch.delete(subject.id);
      let withdrawn = false;
      try {
        if (driven && this.ports.say !== undefined) {
          this.wentOn.add(subject.agent);
          // The same id for the same reset: a repeat after a ledger write that was lost is the same message, never a second one.
          const fate = await this.ports.say(
            subject.id,
            `Ferretry's Warden: the usage limit on ${subject.agent} has reset (${pacificOf(resetAt)}).${notMovedWords(owedJobs(next, subject.id))} Continue from where you stopped.`,
            `${subject.id}:go-on:${reset}`,
          );
          withdrawn = fate === 'withdrawn';
        } else
          await this.ports.resume(
            subject.id,
            `Ferretry's Warden: the usage limit on ${subject.agent} has reset (${pacificOf(resetAt)}).${notMovedWords(owedJobs(next, subject.id))} Re-read your last turn, then continue from where you stopped.`,
          );
        if (!withdrawn) next = withoutStoppedJobs(next, subject.id);
      } catch (error) {
        // The internet was down at the call: nothing was asked of Ferrets, so this reset is NOT marked used and is tried again.
        if (error instanceof OfflineRefusedError) return none;
        // A ferret the owner drives: Mailbox refused the message (text standing in the box, a dialog). Nothing was typed and nobody is
        // alerted: it is the owner's own screen. The reset counts as used, and Activity says "Not sent", never that a start failed.
        if (driven) {
          this.ports.journal.record('fleet.warden_go_on_not_sent', { sessionId: subject.id, agent: subject.agent });
          const detail = `Not sent: the ${subject.agent} limit reset at ${dayTimeOf(resetAt)}, but the message was refused: ${failureMessage(error)}. Nothing was typed, and this reset is not tried again.`;
          return { memory: next, action: { ...base, outcome: 'held', detail }, resumed: false };
        }
        // Counted either way: a resume Ferrets refused is not asked again every sweep, and the flag stays for Jev.
        const detail = `Tried to resume it because the ${subject.agent} limit reset at ${dayTimeOf(resetAt)}, and it did not start: ${failureMessage(error)}.`;
        await this.toLead(
          subject.id,
          `${subject.id}:reset:${reset}`,
          {
            kind: 'cannot_move',
            from: subject.agent,
            because: `the ${subject.agent} limit reset at ${dayTimeOf(resetAt)}`,
            why: { code: 'resume_refused', reason: failureMessage(error) },
          },
          true,
        );
        return { memory: next, action: { ...base, outcome: 'failed', detail }, resumed: false };
      }
      // Mailbox could only KEEP the message (a person has text in the box): it was taken back, nothing was typed, and this reset counts
      // as used, so it can never arrive hours later after the person went on by themselves.
      if (withdrawn) {
        this.ports.journal.record('fleet.warden_go_on_not_sent', { sessionId: subject.id, agent: subject.agent });
        const detail = `Not sent: the ${subject.agent} limit reset at ${dayTimeOf(resetAt)}, but the owner has text waiting in its box, so the message was taken back and nothing was typed. This reset is not tried again.`;
        return { memory: next, action: { ...base, outcome: 'held', detail }, resumed: false };
      }
      this.ports.journal.record('fleet.warden_auto_resumed', { sessionId: subject.id, agent: subject.agent });
      const detail = driven
        ? `Went on for it: the ${subject.agent} limit reset at ${dayTimeOf(resetAt)} and it was still stopped by it a minute later. One message, nothing pressed.`
        : `Resumed it on its own: the ${subject.agent} limit reset at ${dayTimeOf(resetAt)}.`;
      return { memory: next, action: { ...base, outcome: 'done', detail }, resumed: true };
    } catch (error) {
      this.ports.journal.record('fleet.warden_auto_move_failed', {
        sessionId: subject.id,
        message: failureMessage(error),
      });
      await this.listFailed(subject.id, `Not moved: ${failureMessage(error)}.`);
      return none;
    }
  }

  /**
   * One ferret, now, for a trigger outside the sweep — a login past its hard budget, about to be stopped. There
   * is no waiting here: a ferret whose jobs would have to be asked about is left to the stop that was coming.
   * `away` is true when the ferret is no longer on the login that ran out — moved now, or by a sweep that held the
   * lock first — so there is nothing left on that login to stop.
   */
  async relocate(
    subject: AutoMoveSubject,
    config: WardenConfig,
    nowMs: number,
  ): Promise<{ readonly action?: WardenAction; readonly away: boolean }> {
    if (!moveTriggers(config).has(subject.trigger)) return { away: false };
    // A login that ended is moved by the sweep's wave only: it needs the fresh facts and the spread that wave holds.
    if (subject.trigger === 'login_ended') return { away: false };
    return await this.exclusive(async () => {
      if ((await this.ports.agentOf(subject.id)) !== subject.agent) return { away: true };
      // The owner already said Yes to moving it and it waits for its jobs: nothing else moves it, or asks about it.
      if ((await this.waitsNow())?.waits[subject.id] !== undefined) return { away: false };
      const stored = await this.load();
      const memory = observeStay(stored, subject.id, subject.agent, nowMs);
      const result = await this.guarded(subject, config, memory, nowMs);
      if (!sameMemory(result.memory, stored))
        await this.ports.ledger.write(result.memory, result.action === undefined ? [] : [result.action]);
      return { ...(result.action === undefined ? {} : { action: result.action }), away: result.moved };
    });
  }

  /**
   * A ferret that DIED on a login the Warden struck off (its program ended at its start after a move): it is moved ON, by itself and
   * through the same checks as a limit move (the owner's hold, the allowed pairs, the hourly cap, a login struck off is no target),
   * instead of being started again where its login does not start. `not_struck`: its login is not struck off, so the revive goes on
   * as ever. Anything else that is not a move says why, and the ferret is then NOT started on that login.
   */
  /** Whether the login this ferret stands on is struck off right now: the revive does not count its wait for another login as its age. */
  /** Whether the login the ferret stands on is struck off now (the ledger says it; automatic moves on or off). Nothing is read when no login is. */
  async brokenNow(view: WardenSessionView, nowMs: number): Promise<boolean> {
    const made = subjectOf(view, 'rate_limited');
    if (made === undefined) return false;
    const stored = await this.load();
    if (!anyStruckNow(stored, nowMs)) return false;
    const known = await this.ports.facts().catch(() => undefined);
    const own = known?.runtimes.find(runtime => runtimeNamed(runtime, made.agent));
    return own !== undefined && loginFailedNow(stored, own.credential.id, nowMs);
  }

  async struckNow(view: WardenSessionView, config: WardenConfig, nowMs: number): Promise<boolean> {
    if (!moveTriggers(config).has('rate_limited')) return false;
    const made = subjectOf(view, 'rate_limited');
    if (made === undefined) return false;
    const stored = await this.load();
    // No login is struck off now: nothing to read (the logins are not asked for every dead ferret at every look).
    if (!anyStruckNow(stored, nowMs)) return false;
    const known = await this.ports.facts().catch(() => undefined);
    const own = known?.runtimes.find(runtime => runtimeNamed(runtime, made.agent));
    return own !== undefined && loginFailedNow(stored, own.credential.id, nowMs);
  }

  async goOn(
    view: WardenSessionView,
    config: WardenConfig,
    nowMs: number,
  ): Promise<{ readonly kind: 'moved' | 'not_struck' } | { readonly kind: 'held'; readonly reason: string }> {
    // Automatic moves are off (or this kind of move is): nobody is moved by the Warden, and the revive goes on as ever.
    if (!moveTriggers(config).has('rate_limited')) return { kind: 'not_struck' };
    const made = subjectOf(view, 'rate_limited');
    if (made === undefined) return { kind: 'not_struck' };
    // The old login's limit has nothing to do with it: no reset time, no words about a usage limit.
    const { resetAt: _oldReset, ...bare } = made;
    const subject: AutoMoveSubject = { ...bare, struck: true as const };
    return await this.exclusive(async () => {
      const stored = await this.load();
      if (!anyStruckNow(stored, nowMs)) return { kind: 'not_struck' as const };
      // Which login it is cannot be read (Logins is away, or knows no such runtime): nothing says it is struck off, and the revive goes on as ever.
      const known = await this.ports.facts().catch(() => undefined);
      const own = known?.runtimes.find(runtime => runtimeNamed(runtime, subject.agent));
      if (own === undefined || !loginFailedNow(stored, own.credential.id, nowMs))
        return { kind: 'not_struck' as const };
      if ((await this.ports.agentOf(subject.id)) !== subject.agent)
        return { kind: 'held' as const, reason: 'it is no longer on that login' };
      // The owner is asked where it goes (its card stands open): nobody moves it meanwhile.
      const asked = sessionMemory(stored, subject.id);
      if (asked.proposed?.askId !== undefined && asked.proposed.rejected !== true)
        return { kind: 'held' as const, reason: 'the owner is asked where it goes' };
      const memory = observeStay(stored, subject.id, subject.agent, nowMs);
      const result = await this.guarded(subject, config, memory, nowMs);
      if (!sameMemory(result.memory, stored))
        await this.ports.ledger.write(result.memory, result.action === undefined ? [] : [result.action]);
      if (result.moved) return { kind: 'moved' as const };
      // It waits where it is: a stopped ferret is on no list, so the login's item counts it ("and 2 more").
      // The count is made anew at each look (one look = one `nowMs`): a ferret that was moved on, stopped or deleted is no longer in it.
      const waiting = this.waitingOnStruck.get(own.credential.id);
      if (waiting !== undefined) {
        this.advanceWaiting(waiting, nowMs);
        waiting.seen.add(subject.id);
        await this.raiseWaiting(own.credential.id, own.wrapper, waiting);
      }
      return { kind: 'held' as const, reason: result.refused ?? result.action?.detail ?? 'it was not moved' };
    });
  }

  /** A round of moves of WORKING ferrets begins: one ferret for each target in it, and none where a ferret was sent a moment ago. */
  async beginWorkingRound(nowMs: number): Promise<void> {
    await this.exclusive(async () => {
      this.limiter.begin();
      for (const placed of this.placedLog)
        if (nowMs - placed.at < WORKING_ROUND_EVERY_MS) this.limiter.take(placed.login);
    });
  }

  /**
   * One WORKING ferret near its login's limit, now, at a break between two steps (`auto-move-working.ts`): the same lock, ledger, holds and
   * target rules as a resting one. Nothing about it was read in a look, so its facts are read here.
   */
  async moveWorking(subject: AutoMoveSubject, config: WardenConfig, nowMs: number): Promise<Considered | undefined> {
    return await this.exclusive(async () => {
      if (!this.limiter.room() || (await this.waitsNow())?.waits[subject.id] !== undefined) return undefined;
      this.lookFacts = undefined;
      const stored = await this.load();
      const result = await this.guarded(subject, config, stored, nowMs);
      this.lookFacts = undefined;
      if (!sameMemory(result.memory, stored))
        await this.ports.ledger.write(result.memory, result.action === undefined ? [] : [result.action]);
      return result;
    });
  }

  /**
   * The login an LLM verdict's `MOVE (agent)` really moves a ferret to: the one it named when the rules allow
   * it, else the best login they do allow. Throws, with every reason, when there is none — a verdict is never
   * carried out onto a login nobody checked.
   */
  async failoverTarget(
    source: {
      readonly agent: string;
      readonly harness: AutoMoveSubject['harness'];
      readonly model?: string;
      readonly effort?: string;
    },
    named: string,
    config: WardenConfig,
    nowMs?: number,
  ): Promise<{ readonly agent: string; readonly note?: string; readonly reading?: string }> {
    const all = await this.ports.facts();
    // A login the Warden struck off (a moved ferret's program ended at its start there) is no target, named or not.
    const stored = nowMs === undefined ? undefined : await this.load();
    const facts =
      stored === undefined || nowMs === undefined
        ? all
        : {
            ...all,
            runtimes: all.runtimes.filter(
              runtime => runtimeNamed(runtime, source.agent) || !loginFailedNow(stored, runtime.credential.id, nowMs),
            ),
          };
    if (!facts.runtimes.some(runtime => runtimeNamed(runtime, source.agent)))
      throw new Error(`the source login ${source.agent} is unknown, so no move or resume is allowed`);
    const choice = chooseFailoverTarget({
      source,
      named,
      facts,
      targets: config.autoMove.targets,
      minHeadroomPercent: config.autoMove.minHeadroomPercent,
    });
    if (choice.kind === 'none') throw new NoMoveTargetError(`no login could take it. ${triedLine(choice.tried)}`);
    const refused = 'refusedNamed' in choice ? choice.refusedNamed : undefined;
    return {
      agent: choice.runtime.wrapper,
      ...(refused === undefined
        ? {}
        : { note: `${named} was turned down (${refused.why}), so it went to ${choice.runtime.name} instead.` }),
      ...(choice.reading === undefined ? {} : { reading: choice.reading }),
    };
  }

  /**
   * An investigation's `MOVE (agent)`, under the SAME guard as a scheduled move: the one lock, a fail-closed owner-hold
   * read and the hourly cap. The target is always another login, so the move is PROPOSED to the owner and nothing is moved
   * now; it is made when they approve (`approve`). Throws, with the reason, when it cannot be proposed — the verdict is
   * then a failed act. Whether a verdict may act alone at all (`mayActAlone.failover`) is the caller's, and unchanged.
   */
  async failover(
    request: {
      readonly sessionId: string;
      readonly source: { readonly agent: string; readonly harness: AutoMoveSubject['harness'] };
      readonly named: string;
      /** Why it is asked, in the owner's words (a revive's "died 3 times in a row"); absent: an investigation found it stuck. */
      readonly because?: string;
    },
    config: WardenConfig,
    nowMs: number,
  ): Promise<{ readonly agent: string; readonly note?: string }> {
    const { sessionId, source, named } = request;
    return await this.exclusive(async () => {
      // Moved since the verdict was read — by a sweep, a budget stop or a person: there is nothing left to move.
      if ((await this.ports.agentOf(sessionId)) !== source.agent)
        throw new Error('it is no longer on the login the verdict was about, so it was not moved');
      // The Warden's own look at a move: a page only holds when it stands with the owner, and then the question is still asked
      // (its Approve moves it; a failover never moves by itself). Anything else of the owner's holds as ever.
      const blocked = await this.holdNow(sessionId, false, 'with-owner');
      if (blocked !== undefined && (await this.holdNow(sessionId, false, 'ignored')) !== undefined)
        throw new Error(`not moved: ${blocked}`);
      if ((await this.waitsNow())?.waits[sessionId] !== undefined)
        throw new Error('not moved: you already said Yes to moving it, and it waits for its background jobs to end');
      const stored = await this.load();
      const observed = observeStay(stored, sessionId, source.agent, nowMs);
      const resolved = await this.resolveApproval(observed, sessionId, source.agent);
      if (resolved === undefined)
        throw new Error(
          'not moved: whether you were already asked about it could not be checked, so it was not proposed',
        );
      const memory = resolved;
      if (!sameMemory(memory, stored)) await this.ports.ledger.write(memory);
      if (proposedFrom(memory, { id: sessionId, agent: source.agent }))
        throw new Error(
          `not moved: you were already asked about moving it off ${source.agent}, so it was not proposed again`,
        );
      const moves = movesInLastHour(memory, sessionId, nowMs);
      let because = request.because ?? verdictWords(source.agent);
      // A login the Warden struck off (its program ended at its start): the question says that, and not that the ferret "keeps dying".
      if (anyStruckNow(memory, nowMs)) {
        const known = await this.ports.facts().catch(() => undefined);
        const own = known?.runtimes.find(runtime => runtimeNamed(runtime, source.agent));
        if (own !== undefined && loginFailedNow(memory, own.credential.id, nowMs))
          because = `${source.agent}${DID_NOT_START}`;
      }
      if (moves >= config.autoMove.maxMovesPerHour) {
        await this.toLead(sessionId, `${source.agent}->${named}:cap`, {
          kind: 'move_rejected',
          from: source.agent,
          because,
          why: { code: 'cap', moves, max: config.autoMove.maxMovesPerHour },
        });
        throw new Error(
          `not moved: it was already moved ${moves === 1 ? 'once' : `${moves} times`} in the last hour, the most the Warden settings allow`,
        );
      }
      let target: Awaited<ReturnType<WardenAutoMoveService['failoverTarget']>>;
      try {
        const launch = await this.ports.launchOf(sessionId);
        // Only the LIVE model counts: whatever the caller carried is not evidence of what the ferret runs on now.
        const { agent, harness } = source;
        target = await this.failoverTarget({ agent, harness, ...launch }, named, config, nowMs);
      } catch (error) {
        const none = NO_LOGIN.exec(failureMessage(error));
        if (none?.[1] !== undefined)
          await this.toLead(sessionId, `${source.agent}->${named}:no_login`, {
            kind: 'cannot_move',
            from: source.agent,
            because,
            why: { code: 'no_login', tried: none[1] },
          });
        throw error;
      }
      const proposal: MoveProposal = {
        sessionId,
        from: source.agent,
        to: target.agent,
        trigger: 'verdict',
        episode: proposalEpisode(memory, sessionId, `h${String(Math.floor(nowMs / HOUR_MS))}`),
      };
      const pending = withSession(memory, sessionId, entry => ({
        ...entry,
        proposed: this.proposalIntent(proposal, nowMs, because, target.reading),
      }));
      await this.ports.ledger.write(pending);
      const outcome = await this.ports
        .propose(proposal, because, target.reading)
        .catch(error => ({ refused: failureMessage(error) }));
      if (outcome !== 'raised') throw new Error(`not moved: it could not be proposed to you: ${outcome.refused}`);
      this.ports.journal.record('fleet.warden_move_proposed', {
        sessionId,
        from: source.agent,
        to: target.agent,
        trigger: 'verdict',
      });
      await this.toLead(
        sessionId,
        `${source.agent}->${target.agent}:${proposal.episode}`,
        {
          kind: 'move_rejected',
          from: source.agent,
          to: target.agent,
          because,
          why:
            target.reading === undefined
              ? { code: 'investigation' }
              : { code: 'no_fresh_reading', reading: target.reading },
        },
        false,
        proposalKey(proposal),
        undefined,
        // The owner holds the question: this line is for the lead alone and never falls back to the owner's list.
        true,
      );
      const raised = await this.resolveApproval(pending, sessionId, source.agent);
      if (raised !== undefined) await this.ports.ledger.write(raised);
      const note = [target.note, target.reading === undefined ? undefined : `${target.agent} has ${target.reading}.`]
        .filter((part): part is string => part !== undefined)
        .join(' ');
      return { agent: target.agent, ...(note === '' ? {} : { note }) };
    });
  }

  /** Lists a ferret that could not be moved on the machine item. Total: the list is a courtesy to the owner, never a reason to throw. */
  private async listFailed(sessionId: string, detail: string): Promise<void> {
    try {
      await this.ports.failed?.(sessionId, (await this.ports.mask?.(detail)) ?? detail, false);
    } catch {
      // Total: see above.
    }
  }

  /** The owner-hold read, total: a read that throws is a reason not to move. */
  private async holdNow(
    sessionId: string,
    loginEnded = false,
    pages: 'any' | 'with-owner' | 'ignored' = 'any',
  ): Promise<string | undefined> {
    try {
      return await this.ports.ownerHold(sessionId, { loginEnded, ...(pages === 'any' ? {} : { pages }) });
    } catch (error) {
      return `whether something of the owner's is open on it could not be checked (${failureMessage(error)})`;
    }
  }
  async moveCandidates(
    sessions: readonly Pick<WardenSessionView, 'config'>[],
    config: WardenConfig,
  ): Promise<readonly WardenMoveCandidates[]> {
    return await moveCandidates(this.ports, sessions, config);
  }

  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.lock.then(work, work);
    this.lock = run.catch(() => undefined);
    return await run;
  }

  /** The ledger as stored. One that cannot be read as a ledger starts over, and says so in the journal. */
  private async load(): Promise<AutoMoveMemory> {
    const parsed = parseAutoMoveMemory(await this.ports.ledger.read());
    if (parsed !== undefined) return parsed;
    this.ports.journal.record('fleet.warden_auto_move_ledger_reset', {});
    return EMPTY_AUTO_MOVE_MEMORY;
  }

  private async guarded(
    subject: AutoMoveSubject,
    config: WardenConfig,
    incoming: AutoMoveMemory,
    nowMs: number,
    wave?: Wave,
  ): Promise<Considered> {
    // The one place an episode learns its reset time: before ANY guard below (owner hold, cap, pause, approval) can return.
    const memory = learnReset(incoming, subject);
    try {
      // Moved since the fleet was read — by the other path, or by a person: this episode is over.
      if ((await this.ports.agentOf(subject.id)) !== subject.agent) return { memory: incoming, moved: false };
      const observed = observeStay(memory, subject.id, subject.agent, nowMs);
      const resolved = await this.resolveApproval(observed, subject.id, subject.agent);
      if (resolved === undefined)
        return this.hold(
          subject,
          observed,
          nowMs,
          'approvals_unread',
          'Not moved: the move approval could not be checked. No move or new approval is allowed until Asks can be read.',
        );
      const settled = await this.takeBackAfterTheHour(subject, resolved, nowMs, wave, config);
      const asked = sessionMemory(settled, subject.id).proposed;
      // An older No of this ferret does not hold in a later end of its login once the owner said Yes to that end's question: the move goes on
      // to the gate, which checks it again.
      const oldNo = asked?.rejected === true && yesOverOlderNo(settled, subject, asked);
      if (asked?.from === subject.agent && !oldNo) {
        if (asked.askId === undefined)
          return this.hold(
            subject,
            settled,
            nowMs,
            'proposal_intent',
            'Not moved: the request for a move approval is still unresolved; no approval has been confirmed raised. The Warden will retry the same request on its next check.',
          );
        const episode = vetoEpisode(subject);
        if (sessionMemory(settled, subject.id).vetoTold === episode) return { memory: settled, moved: false };
        const resolve = asked.rejected
          ? 'Review the rejected move approval; move the ferret yourself to change its login.'
          : 'Open the move approval to approve it, or move the ferret yourself.';
        const why = asked.rejected
          ? `of your No on ${dayTimeOf(instantMs(asked.rejectedAt ?? asked.at) ?? nowMs)}`
          : 'the move approval is still unanswered';
        const later =
          !asked.rejected && askedInTheHour(asked.raiseKey)
            ? 'Without an answer the Warden decides by itself once automatic moves have begun.'
            : 'Both logins must have "Allow automatic moves" on for future automatic moves.';
        const detail = `Automatic moves off ${subject.agent} stay off because ${why}. ${resolve} ${later}`;
        return {
          moved: false,
          memory: withSession(settled, subject.id, entry => ({ ...entry, vetoTold: episode })),
          action: {
            at: isoFromMs(nowMs),
            sessionId: subject.id,
            action: 'failover',
            outcome: 'held',
            by: 'warden',
            actor: 'auto',
            fromAgent: subject.agent,
            detail,
          },
        };
      }
      const read = await readMoveLaunch(this.ports, subject, settled, nowMs);
      const { launch } = read;
      if (launch === undefined)
        return this.hold(
          subject,
          read.memory,
          nowMs,
          'launch_unread',
          'Not moved: its current model could not be established; the Warden will check again.',
        );
      const { effort: _staleEffort, ...current } = subject;
      return await this.consider({ ...current, ...launch }, config, read.memory, nowMs, wave);
    } catch (error) {
      // A provider outage is not this ferret's failure: it waits where it is, listed once, and the next sweep tries again.
      if (error instanceof FactsUnavailableError) return await this.holdUnavailable(subject, memory, nowMs, error);
      // Nothing here may throw at the sweep or the budget tick: an unexpected failure is one failed action.
      this.ports.journal.record('fleet.warden_auto_move_failed', {
        sessionId: subject.id,
        message: failureMessage(error),
      });
      await this.listFailed(subject.id, `Not moved: ${failureMessage(error)}.`);
      return await this.holdAndLead(
        subject,
        memory,
        nowMs,
        'error',
        `Not moved: ${failureMessage(error)}.`,
        {
          kind: 'cannot_move',
          from: subject.agent,
          because: becauseOf(subject),
          why: { code: 'unexpected', reason: failureMessage(error) },
          ...resetFacts(subject, config, nowMs),
        },
        'failed',
      );
    }
  }

  /**
   * The ONE ask for fresh numbers, whoever needs them (a look's facts, or a ferret near its limit). It waits at most
   * {@link NUMBERS_READ_BOUND_MS}: a slow login must not hold the one lock every ferret's move runs under, so an ask that has not
   * answered by then is no number and nothing is moved on it. Answers the logins nobody was asked about (Logins had just been
   * asked for a move): for those this was no try; or `no-answer` when the bound ran out first. Never throws.
   */
  private async askNumbers(ids: readonly string[]): Promise<readonly string[] | 'no-answer'> {
    const { refreshNumbers } = this.ports;
    if (refreshNumbers === undefined) return [];
    let stopWaiting: (() => void) | undefined;
    try {
      const ask = refreshNumbers.call(this.ports, ids);
      // A port with no clock waits for the answer; the wiring always gives one (the kernel's), so a slow login never holds the lock for long.
      const { after } = this.ports;
      return await (after === undefined
        ? ask
        : Promise.race([
            ask,
            new Promise<'no-answer'>(resolve => {
              stopWaiting = after(NUMBERS_READ_BOUND_MS, () => resolve('no-answer'));
            }),
          ]));
    } catch {
      // A read that did not come is no number: nothing is moved on it.
      return [];
    } finally {
      stopWaiting?.();
    }
  }

  /** The facts every ferret at a usage limit of ONE look is judged from: read once, by the first of them. */
  private async factsOfThisLook(): Promise<PackFleetFacts> {
    // ONE read per look. A fresh number of a marked login is asked for in {@link freshNumbers}, the one way to ask, with its bounds.
    this.lookFacts ??= await this.ports.facts();
    return this.lookFacts;
  }

  private async consider(
    subject: AutoMoveSubject,
    config: WardenConfig,
    memory: AutoMoveMemory,
    nowMs: number,
    wave?: Wave,
  ): Promise<Considered> {
    const settings = config.autoMove;
    const because = becauseOf(subject);
    const endedKey =
      subject.trigger === 'login_ended' && subject.loginId !== undefined
        ? endKey(subject.id, subject.loginId, subject.signIn ?? 0)
        : undefined;
    // This sign-in's end was already dealt with (moved, or the move is being redone below): nothing twice.
    if (endedKey !== undefined && memory.ends?.[endedKey]?.phase === 'done') return { memory, moved: false };
    // A refused or failed try waits out its own pause (a retryable one is tried again afterwards, the next login first),
    // and jobs that outlived being stopped wait for the owner: nothing is tried again before then.
    if (retryPending(memory, subject, nowMs)) return { memory, moved: false };
    const held = sessionMemory(memory, subject.id).held;
    if (STICKY_REASONS.some(reason => held === autoMoveHoldKey(subject, reason))) return { memory, moved: false };

    // A ferret the owner drives, on a limit whose automatic continue the PERSON cancelled, is not moved by the Warden either: the move types its
    // note and starts a turn, against the Esc. The same read as the go-on's, before any login is chosen; a limit anew writes a new waiting note and
    // is free again. A move the person asks for by hand, or a Yes to a question (`approve`), does not come through here. An unreadable end is not a
    // cancel: today's move rule decides.
    if (
      subject.mode === 'interactive' &&
      subject.trigger === 'rate_limited' &&
      subject.near === undefined &&
      subject.resetAt !== undefined
    ) {
      const seen = await this.ports.movedSince?.(subject.id, subject.resetAt).catch(() => undefined);
      if (seen === 'cancelled') return { memory, moved: false };
    }

    // Near its limit nothing is cut yet: anything but a quiet moment says nothing and the next sweep looks again.
    if (subject.near !== undefined && (await nearHold(this.ports, subject, memory, config, nowMs)) !== undefined)
      return { memory, moved: false };

    // A page that stands with the owner is the ONLY hold when the same look with pages ignored (what an owner's Yes reads) is clear:
    // then the Warden never moves it by itself, but a pair it would ASK about is asked as ever (the Approve moves it). Decided by the
    // two reads, never by matching a sentence.
    const owner = await this.holdNow(subject.id, subject.trigger === 'login_ended', 'with-owner');
    const pageOnly =
      owner !== undefined &&
      (await this.holdNow(subject.id, subject.trigger === 'login_ended', 'ignored')) === undefined;
    if (owner !== undefined && !pageOnly)
      return this.hold(subject, memory, nowMs, 'owner', `Not moved although ${because}: ${owner}.`);

    // A ferret whose login ended BEFORE ITS FIRST ANSWER has no conversation: there is nothing a move could resume, so no question
    // is put to the owner and no move is tried; the lead (else the owner's quiet list) hears it once.
    if (subject.trigger === 'login_ended' && (await this.nothingToResume(subject.id))) {
      const words = noConversationWords(subject.agent);
      return await this.holdAndLead(subject, memory, nowMs, 'no_conversation', `Not moved: ${words}`, {
        kind: 'cannot_move',
        from: subject.agent,
        because,
        why: { code: 'unexpected', reason: words },
      });
    }

    const moves = movesInLastHour(memory, subject.id, nowMs);
    if (moves >= settings.maxMovesPerHour)
      return await this.holdAndTell(
        subject,
        memory,
        nowMs,
        'cap',
        `Not moved although ${because}: it was already moved ${moves === 1 ? 'once' : `${moves} times`} in the last hour, the most the Warden settings allow.`,
        {
          kind: 'move_rejected',
          from: subject.agent,
          because,
          why: { code: 'cap', moves, max: settings.maxMovesPerHour },
          ...resetFacts(subject, config, nowMs),
        },
      );
    // Said to nobody: a look a few minutes later knows whether the login it is on now is really used up.
    if (subject.trigger === 'rate_limited' && subject.struck !== true && movedJustNow(memory, subject.id, nowMs))
      return { memory, moved: false };

    let target: FleetRuntimeView;
    let reading: string | undefined;
    /** Logins was asked for the target's number in this look (or within the hour of one that found none) and the number is still not there. */
    let askedAnew = false;
    let facts: PackFleetFacts;
    if (endedKey !== undefined && wave !== undefined) {
      // A resting login's number is nearly always older than the rule: ask Logins for a fresh one of the marked targets first, as at a
      // limit, or a marked pair would always become a question. When the ask is paused (a minute, or an hour after one that found nothing) the
      // ferret goes on, as at a limit, and the owner is not asked.
      // The ask goes to every login that could take the ferret but for an OLD number: its ceiling under the floor must not keep it from being read anew.
      const askedEnded = await this.freshNumbers(
        subject,
        rankMoveTargets({
          source: subject,
          facts: wave.facts,
          targets: settings.targets,
          minHeadroomPercent: 0,
          trigger: 'login_ended',
        }).ready,
        wave.facts,
        config,
        nowMs,
      );
      if (askedEnded.facts !== undefined) {
        wave.facts = askedEnded.facts;
        this.lookFacts = askedEnded.facts;
        askedAnew = true;
      }
      // The ask is paused (the reader answers a login once a minute, and an ask that found nothing is not repeated for an hour): the number could not
      // be had now, so a marked login counts as usable until it says it is full, the ferret goes by itself and nobody waits behind the first. An
      // unmarked pair is the question as ever.
      if (askedEnded.paused !== undefined) askedAnew = true;
      facts = wave.facts;
      const picked = await this.chooseEnded(subject, config, memory, nowMs, wave, endedKey, because);
      if ('target' in picked) {
        target = picked.target;
        reading = noFreshReading(target, wave.facts);
      } else return picked;
    } else {
      // The facts of THIS look: the ones a ferret's ask already refreshed (every later ferret of the look sees them too, with or without a
      // wave), else the wave's, else one read.
      facts = this.lookFacts ?? wave?.facts ?? (await this.factsOfThisLook());
      const rank = (known: PackFleetFacts, floor = settings.minHeadroomPercent) =>
        rankMoveTargets({
          source: subject,
          facts: known,
          targets: settings.targets,
          minHeadroomPercent: floor,
        });
      let ranked = rank(facts);
      // A login whose OLD number shows at most a few percent left is not "full": it is unread. It is asked about like any other, so the floor is
      // held against the number that comes back, never against the one that is too old to say.
      const asked = await this.freshNumbers(subject, rank(facts, 0).ready, facts, config, nowMs);
      if (asked.facts !== undefined) {
        facts = asked.facts;
        ranked = rank(facts);
        this.lookFacts = asked.facts;
        if (wave !== undefined) wave.facts = asked.facts;
        askedAnew = true;
      }
      const ready =
        subject.near === undefined
          ? withoutTerminal(ranked.ready, facts)
          : nearTargets(withoutTerminal(ranked.ready, facts), facts, subject, config, this.nearPlaced);
      const failed = failedTargets(memory, subject);
      // A login a move landed on and failed on stays out for every ferret for an hour: the Warden sends nobody there by itself.
      const struckOff = (runtime: FleetRuntimeView): boolean => loginFailedNow(memory, runtime.credential.id, nowMs);
      const untried = ready.filter(runtime => !hasFailed(failed, runtime) && !struckOff(runtime));
      // A marked target with a fresh number comes first (and the spread is among THEM): one login whose number stays old, because its
      // read fails, must neither hold the others back (the pause below) nor be picked for the room its old number shows (a question).
      // Near the limit the target was already judged by its OWN 90 s rule (`nearTargets`): usableNow's 30 s rule would put a marked login
      // whose number is a minute old behind an unmarked one, and an unmarked one is a question. So the marked pairs come first here too.
      const usable =
        subject.near === undefined
          ? usableNow(untried, facts, subject.agent)
          : markedPairs(untried, facts, subject.agent);
      // No marked pair can take it now. Nothing is asked (an unmarked login must not turn it into a question) when a marked login
      // with room (1) is held back only because it took another ferret in this sweep: the next look moves this one; or (2) has a
      // number that is only too old because the ask for numbers is paused for the MINUTE: the next look asks for it. The pause of the
      // HOUR leaves the question as it is.
      if (subject.near !== undefined && usable.length === 0) {
        const markedWaiting = markedPairs(
          nearTargets(withoutTerminal(ranked.ready, facts), facts, subject, config, new Set()).filter(
            runtime => !hasFailed(failed, runtime) && !struckOff(runtime),
          ),
          facts,
          subject.agent,
        );
        const markedOld =
          asked.paused === 'minute'
            ? markedPairs(
                ranked.ready.filter(runtime => nearNumberOld(runtime, facts) === true),
                facts,
                subject.agent,
              )
            : [];
        if (markedWaiting.length > 0 || markedOld.length > 0) return { memory, moved: false };
      }
      // The owner's Yes for the whole limit ("and the other ferrets"): every ferret of it goes where the Yes went, before any spread.
      const yesTo =
        subject.trigger === 'rate_limited'
          ? memory.loginYes?.[loginYesKey(subject.agent, episodeOf(subject, nowMs))]?.to
          : undefined;
      // Also a login under the room the settings ask for: the Yes named it on a card that listed it.
      const yesFirst =
        yesTo === undefined
          ? undefined
          : withoutTerminal(rank(facts, Math.min(settings.minHeadroomPercent, NOTHING_LEFT_PERCENT)).ready, facts).find(
              runtime => runtime.wrapper === yesTo && !hasFailed(failed, runtime),
            );
      const first =
        yesFirst !== undefined
          ? yesFirst
          : usable.length > 0
            ? subject.near === undefined
              ? pickSpread(usable, facts, wave?.placed ?? this.lookPlaced)
              : pickMostRoomNear(usable, facts)
            : untried.length > 0
              ? // No marked login has a number to use: a marked one still comes before a login the owner took out (a question), the ask for its
                // number having been made.
                pickSpread(
                  markedPairs(untried, facts, subject.agent).length > 0
                    ? markedPairs(untried, facts, subject.agent)
                    : untried,
                  facts,
                  wave?.placed ?? this.lookPlaced,
                )
              : untriedFirst(
                  ready.filter(runtime => !struckOff(runtime)),
                  failed,
                )[0];
      if (first === undefined) {
        // (A marked login that took another ferret in this sweep, or whose number is only too old for the minute, is a wait for the
        // next look, not "no room": that is decided above, before any login is picked.)
        if (subject.near !== undefined) {
          // The terminal's own sign-in is never read before a move, so without a number that is there it is no target: no move, and
          // ONE line to the lead (no question to the owner) that says why.
          const terminal = ranked.ready.find(runtime => isTerminalLogin(runtime, facts));
          // A login that HAS room but is not marked for automatic moves (this one or the target) is no "no room": say what is true.
          const markedOf = (runtime: FleetRuntimeView): boolean =>
            facts.credentials.find(row => row.id === runtime.credential.id)?.allowAutoMove === true;
          const from = facts.runtimes.find(runtime => runtime.wrapper === subject.agent);
          const roomy = ranked.ready.filter(runtime => !isTerminalLogin(runtime, facts));
          const notMarked =
            roomy.length === 0
              ? undefined
              : from !== undefined && !markedOf(from)
                ? subject.agent
                : roomy.some(markedOf)
                  ? undefined
                  : roomy.map(runtime => runtime.wrapper).join(', ');
          // Every one of them has its switch on and only the hour after the notice still runs: that is what is said, not "allow them".
          const laterOf = (runtime: FleetRuntimeView): boolean =>
            facts.credentials.find(row => row.id === runtime.credential.id)?.movesLater === true;
          const begins =
            notMarked !== undefined &&
            [...(from === undefined ? [] : [from]), ...roomy].every(each => markedOf(each) || laterOf(each))
              ? facts.movesFrom === undefined
                ? 'one hour after the notice about them'
                : pacificOf(facts.movesFrom)
              : undefined;
          return await this.nearNoRoom(subject, memory, nowMs, config, terminal?.credential.id, notMarked, begins);
        }
        // A login UNDER the room the settings ask for is still a login a person may pick (a Yes asks for none): the card lists what is left.
        // A login that just did not start is no login to ask about (the card lists it, marked, once a question is asked for another reason).
        const under = withoutTerminal(
          rank(facts, Math.min(settings.minHeadroomPercent, NOTHING_LEFT_PERCENT)).ready,
          facts,
        ).filter(runtime => !loginFailedNow(memory, runtime.credential.id, nowMs));
        const room = under[0];
        // A limit whose reset has passed is resumed, never asked about (the same rule as below, before any question is put).
        if (room !== undefined && !limitPassed(subject, nowMs))
          return await this.propose(subject, config, room, memory, nowMs, because, noFreshReading(room, facts), {
            code: 'room',
          });
        const triedAll = [
          ...ranked.tried,
          ...ranked.ready
            .filter(runtime => loginFailedNow(memory, runtime.credential.id, nowMs))
            .map(runtime => ({
              runtime: runtime.wrapper,
              why: `a ferret moved there gave no sign of life, left alone until ${pacificOf((instantMs(memory.loginFailed?.[runtime.credential.id]?.at ?? '') ?? nowMs) + HOUR_MS)}`,
            })),
        ];
        const detail = `Not moved although ${because}: no login could take it. ${triedLine(triedAll)} ${stayPutWords(subject, config, nowMs)}`;
        const cause: LeadCause = {
          kind: 'cannot_move',
          from: subject.agent,
          because,
          why: { code: 'no_login', tried: triedLine(triedAll) },
          ...resetFacts(subject, config, nowMs),
        };
        // A ferret that waits on a login that did not start raises no stop of its own, and is told to nobody as "cut at its limit": the
        // login's one item says it, and nobody reads that the login hit a limit when it did not start. It is looked at again at each look.
        // Only a ferret that ENDED there (the revive's road), or that the Warden's own move put there when it did not start (its last move is
        // not before the strike: read from the ledger, which a restart keeps): one that lived and worked on the login, and truly reaches its
        // limit, is told as ever, for nobody may stand still without a word.
        const standsOn = facts.runtimes.find(runtime => runtime.wrapper === subject.agent);
        const struckAt =
          standsOn === undefined ? undefined : instantMs(memory.loginFailed?.[standsOn.credential.id]?.at ?? '');
        const movedAt = instantMs(sessionMemory(memory, subject.id).moves.at(-1) ?? '');
        const cameThere = struckAt !== undefined && movedAt !== undefined && movedAt >= struckAt;
        if (
          (subject.struck === true || cameThere) &&
          standsOn !== undefined &&
          loginFailedNow(memory, standsOn.credential.id, nowMs)
        ) {
          // The owner has the login's one item; the ferret's LEAD is told, once for the episode, what is true: the login did not start and
          // no other can take it (never that it hit a usage limit).
          const says = `${subject.agent}${DID_NOT_START}`;
          // The limit of the ferret's OLD login is no reason to wait for this one (which hit none, and may be tried again an hour after the
          // strike): the words and the cause carry no reset time, as the revive's road carries none.
          const { resetAt: _oldLimit, ...atTheStrike } = subject;
          const quietDetail = `Not moved although ${says}: no login could take it. ${triedLine(triedAll)} ${stayPutWords(atTheStrike, config, nowMs)}`;
          const quietCause: LeadCause = {
            kind: 'cannot_move',
            from: subject.agent,
            because: says,
            why: { code: 'no_login', tried: triedLine(triedAll) },
          };
          return await this.holdNoTarget(
            subject,
            memory,
            nowMs,
            quietDetail,
            quietCause,
            config,
            triedAll,
            `not_started|${standsOn.credential.id}|${memory.loginFailed?.[standsOn.credential.id]?.at ?? ''}`,
          );
        }
        return await this.holdNoTarget(subject, memory, nowMs, detail, cause, config, triedAll);
      }
      // A pause of the ASK (the minute, the hour) must never turn a move between two MARKED logins into a question for the owner:
      // the number is only too old because nobody may ask for it just now. In the minute nothing is said and nothing changes (the
      // next look asks again); in the hour it is "no login could take it" (the lead once, resumed at the reset), no question.
      if (
        subject.near === undefined &&
        asked.paused !== undefined &&
        noFreshReading(first, facts) !== undefined &&
        allowedMove(facts, subject.agent, first) !== undefined
      ) {
        // The hour of a read that found no room: the login it could not read says nothing against it, so it takes the ferret (below).
        if (asked.paused === 'minute') return { memory, moved: false };
      }
      askedAnew ||= asked.paused === 'hour';
      target = first;
      // A near-limit target was judged on its own 90 s rule above; the 30 s rule would turn a marked pair into a question.
      reading = subject.near === undefined ? noFreshReading(first, facts) : undefined;
    }

    // A limit whose reset has already passed is RESUMED (the ferrets that sat at a limit for hours are all found in the first look after
    // an update), never moved and never asked about.
    if (limitPassed(subject, nowMs)) return { memory, moved: false };
    // Every target is another login (never the one that ran out). Between two logins the owner marked allowed the Warden
    // moves it by itself, under the same checks an approved move makes; any other pair is the owner's to approve, so nothing
    // is stopped or moved now (its jobs are dealt with when they approve).
    // A ferret the owner was already asked about, and who said no (or has not answered), stays as they left it: the
    // marks never turn an open or rejected proposal into a move behind their back.
    // A target with no fresh usage reading is never moved to by itself either: it is proposed, with the reason.
    // The owner's Yes to the ONE question for an ended login (answered for one of its ferrets, onto this target) holds for every ferret of
    // the same end: each is moved, once, without a question of its own.
    const yesTarget =
      subject.trigger === 'login_ended' || subject.trigger === 'rate_limited'
        ? memory.loginYes?.[loginYesKey(subject.agent, episodeOf(subject, nowMs))]?.to
        : undefined;
    // The owner's No for this login and this end holds for every ferret of it, also between two logins marked allowed and also after the ferret
    // it was asked about has gone.
    if (
      (subject.trigger === 'login_ended' || subject.trigger === 'rate_limited') &&
      memory.loginNo?.[loginYesKey(subject.agent, episodeOf(subject, nowMs))] !== undefined
    )
      return await this.waitsBehind(subject, config, target, memory, nowMs, because, 'no');
    // A number that could not be had after the ask is no reason to ask the person: the login counts as usable until it says it is full.
    const unread = reading !== undefined && !askedAnew;
    const allowed =
      yesTarget === target.wrapper ||
      (!(proposedFrom(memory, subject) || unread) && allowedMove(facts, subject.agent, target) !== undefined);
    if (!allowed) {
      // A working ferret is never asked about: it works on, and the question is put when it rests or is cut.
      if (subject.working === true) return { memory, moved: false };
      // ONE question per login before anything is cut: the owner's answer holds for every ferret on it.
      if (subject.near !== undefined && nearAsked(memory, subject)) return { memory, moved: false };
      const why = offWhy(facts, subject.agent, target) ?? askedWhy(facts, subject.agent, target);
      return await this.propose(subject, config, target, memory, nowMs, because, reading, why);
    }
    // Between two marked logins, or on a Yes for the whole login: a page with the owner holds it, as any hold did, until it is given back.
    if (pageOnly && owner !== undefined)
      return this.hold(subject, memory, nowMs, 'owner', `Not moved although ${because}: ${owner}.`);
    const result = await this.carryOut(
      subject,
      config,
      memory,
      nowMs,
      target,
      because,
      undefined,
      false,
      undefined,
      askedAnew,
    );
    if (!result.moved) return result;
    // By LOGIN, never by runtime: an added login brings a runtime of its own name, and both fill the same windows.
    const login = target.credential.id;
    this.lookPlaced.set(login, (this.lookPlaced.get(login) ?? 0) + 1);
    this.limiter.take(login);
    this.placedLog.push({ at: nowMs, login });
    // A moved ferret's end is dealt with: it is not parked (and so not resumed) as a ferret left on its dead login.
    return endedKey === undefined
      ? result
      : { ...result, memory: withEnd(result.memory, endedKey, endRecord(subject, 'done', target.wrapper, nowMs)) };
  }

  /** The ferrets near their limit this sweep, from the facts the wave read, or one read of its own. Unread facts move nobody. */
  private async nearSubjects(
    fleet: readonly WardenSessionView[],
    config: WardenConfig,
    wave: Wave | undefined,
    earlier: readonly AutoMoveSubject[],
  ): Promise<readonly AutoMoveSubject[]> {
    const taken = new Set(earlier.map(subject => subject.id));
    // No ferret at an idle prompt: nothing to look at, and no read of the facts for it.
    if (!fleet.some(view => nearCandidate(view, taken))) return [];
    try {
      const facts = wave?.facts ?? (await this.ports.facts());
      return nearLimitSubjects(fleet, config, facts, taken);
    } catch {
      return [];
    }
  }

  /**
   * Just before a move at a usage limit or near it: ask Logins for a fresh number of the MARKED candidates whose own is too old
   * (a resting login's number is nearly always older than the rule, so it would only be asked about, never moved to). The terminal's own
   * sign-in is NEVER named: the owner allowed that read for a person's add, sign-in and Check now only. At most once a minute
   * for the whole Warden, and when the numbers then said none has room, not again for this login and window for an hour. The ask
   * waits at most {@link NUMBERS_READ_BOUND_MS} (a slow login must not hold the one lock every other ferret's move runs under);
   * an ask that has not answered by then is no number, and writes no such hour. Each ask is written in the journal (ids only). The hour after "none has
   * room" ends early when the reset of one of the logins it asked about has passed. Returns the facts read again (when it asked),
   * and `paused` when it did NOT ask only because a pause holds (the minute, or the hour): a number that is too old for that reason
   * must never turn a move between two marked logins into a question for the owner.
   */
  private async freshNumbers(
    subject: AutoMoveSubject,
    ready: readonly FleetRuntimeView[],
    facts: PackFleetFacts,
    config: WardenConfig,
    nowMs: number,
  ): Promise<{ readonly facts?: PackFleetFacts; readonly paused?: 'minute' | 'hour' }> {
    const { refreshNumbers } = this.ports;
    if (refreshNumbers === undefined) return {};
    // The terminal's own sign-in is never named: the owner allowed that read for a person's add, sign-in and Check now only.
    const ids = [
      ...new Set(
        ready
          .filter(runtime => {
            if (isTerminalLogin(runtime, facts)) return false;
            if (facts.credentials.find(row => row.id === runtime.credential.id)?.allowAutoMove !== true) return false;
            return subject.near === undefined
              ? noFreshReading(runtime, facts) !== undefined
              : nearNumberOld(runtime, facts) === true;
          })
          .map(runtime => runtime.credential.id),
      ),
    ];
    if (ids.length === 0) return {};
    const key =
      subject.near === undefined
        ? `${subject.agent}|${subject.trigger}|${resetKey(subject.resetAt)}`
        : `${subject.agent}|${subject.near.window}|${resetKey(subject.near.resetsAt)}`;
    const none = this.numbersFoundNone.get(key);
    if (
      none !== undefined &&
      nowMs - none.at < NUMBERS_NONE_AGAIN_MS &&
      (none.reset === undefined || nowMs < none.reset)
    )
      return { paused: 'hour' };
    if (nowMs - this.lastNumbersMs < NUMBERS_MIN_GAP_MS) return { paused: 'minute' };
    this.lastNumbersMs = nowMs;
    const answer = await this.askNumbers(ids);
    const held = answer === 'no-answer' ? [] : answer;
    const read = ids.filter(id => !held.includes(id));
    // Nobody was asked: no try, so nothing is written of it and nothing is concluded from it. It is asked again a minute later.
    if (read.length === 0) return { paused: 'minute' };
    this.ports.journal.record('fleet.warden_move_number_read', {
      sessionId: subject.id,
      agent: subject.agent,
      logins: read,
    });
    let fresh: PackFleetFacts;
    try {
      fresh = await this.ports.facts();
    } catch {
      return {};
    }
    const rankedAgain = rankMoveTargets({
      source: subject,
      facts: fresh,
      targets: config.autoMove.targets,
      minHeadroomPercent: config.autoMove.minHeadroomPercent,
      ...(subject.trigger === 'login_ended' ? { trigger: 'login_ended' as const } : {}),
    }).ready;
    const placeable =
      subject.near === undefined
        ? rankedAgain.filter(runtime => noFreshReading(runtime, fresh) === undefined)
        : nearTargets(rankedAgain, fresh, subject, config, new Set());
    // "None has room" only when every one of them was truly asked and answered in time: a slow login is asked again a minute later, and what is
    // decided and told at THIS look stays the same, so a login that is slow for good never leaves a ferret waiting in silence.
    if (placeable.length === 0 && held.length === 0 && answer !== 'no-answer') {
      // The hour ends early when one of these logins' windows resets: its number says nothing after that.
      const resets = fresh.credentials
        .filter(row => ids.includes(row.id))
        .flatMap(row => [row.usage.fiveHour, row.usage.weekly, ...(row.usage.provider?.windows ?? [])])
        .map(window => instantMs(window.resetsAt))
        .filter((reset): reset is number => reset !== undefined && reset > nowMs);
      this.numbersFoundNone.set(key, { at: nowMs, reset: resets.length === 0 ? undefined : Math.min(...resets) });
    }
    return { facts: fresh };
  }

  /**
   * Near its limit and no login has room: one Activity line, one message to EACH lead per login and window (ferrets with no lead share one). Nothing is cut yet,
   * so the owner is not asked, nothing is stopped, and no stop is reported (that begins at the limit).
   */
  private async nearNoRoom(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    config: WardenConfig,
    terminal?: string,
    notMarked?: string,
    begins?: string,
  ): Promise<Considered> {
    const words = nearNoRoomWords(subject, terminal, notMarked, begins);
    const { detail } = words;
    // Said once per login, window and lead, not again after every new turn of the ferret: another lead's ferret is news to that lead.
    const key = subject.lead === undefined ? words.key : `${words.key}|lead:${subject.lead}`;
    if (this.nearTold.has(key)) return { memory, moved: false };
    this.nearTold.add(key);
    const held = this.hold(subject, memory, nowMs, 'near_no_room', detail);
    const resetAt = instantMs(subject.near?.resetsAt);
    const resetPart =
      resetAt === undefined || resetAt <= nowMs ? {} : resetFacts({ ...subject, resetAt }, config, nowMs);
    // Where a login HAS room and only the marks are missing, "no login could take it" is untrue: say only that automatic moves are not allowed.
    const cause: LeadCause =
      notMarked !== undefined
        ? {
            kind: 'move_rejected',
            from: subject.agent,
            because: becauseOf(subject),
            why: {
              code: 'refused',
              reason:
                begins === undefined
                  ? `automatic moves are not allowed for ${notMarked}`
                  : `automatic moves begin ${begins}`,
            },
            ...resetPart,
          }
        : {
            kind: 'cannot_move',
            from: subject.agent,
            because: becauseOf(subject),
            why: {
              code: 'no_login',
              tried:
                terminal === undefined
                  ? 'No other login has a fresh reading with room.'
                  : `No other login has a fresh reading with room; ${terminal} is the terminal's own sign-in, which a move never reads.`,
            },
            ...resetPart,
          };
    // The ferret still RUNS and nothing is cut yet: the owner is not asked. Without a lead the line stays unsent and never reaches their list.
    const heard = await this.toLead(subject.id, key, cause, false, undefined, undefined, true).catch(
      () => 'unsent' as const,
    );
    // A lead nobody could reach has not been told: the next look tells it again. (The ferret's own line stands once either way.)
    if (heard === 'unsent' && subject.lead !== undefined) this.nearTold.delete(key);
    return held;
  }

  /**
   * Asks the owner to approve moving this ferret to `target`, once per episode: the standing approval is the answer, and a
   * rejected one is never asked again automatically on that source login. The ferret stays where it is
   * meanwhile, as it does when nowhere qualifies.
   */
  /** The pick that just failed, by ferret: that login is marked in the list when the card comes back, and the reason stands in a line. In memory only: a restart forgets it. */
  /** The ferret a card was last drawn for, and what it was drawn from: a pick that fails draws the card again from it, for that ferret alone, at once. */
  private readonly lastCard = new Map<string, LastCard>();

  private readonly justFailed = new Map<
    string,
    {
      readonly login: string;
      readonly reason: string;
      readonly count: number;
      readonly atMs: number;
      /** The sentence the card says of it, when it is not "The move to X did not work: <reason>". */
      readonly words?: string;
      /** False when the login's program LIVES: it is then no "just failed" login for any card. */
      readonly struck?: boolean;
    }
  >();

  /** How many ferrets the last look found at the limit of each login (kept after the look, for a card drawn outside one). */
  private lastAtLimit: ReadonlyMap<string, number> = new Map();

  /** The owner's list of targets of the card being drawn (empty: every login). */
  private cardTargets: readonly string[] = [];

  private async propose(
    subject: AutoMoveSubject,
    config: WardenConfig,
    wanted: FleetRuntimeView,
    memory: AutoMoveMemory,
    nowMs: number,
    because: string,
    reading?: string,
    why?: AskedWhy,
    cameFrom?: { readonly login: string; readonly others: number },
  ): Promise<Considered> {
    // A ferret that stands dead on a login that did not start is never asked about: the only login left needs the owner's yes, and the
    // login's own item says so. It is held quietly, and the look is made again.
    if (subject.struck === true)
      return this.hold(
        subject,
        memory,
        nowMs,
        'needs_yes',
        `Not moved: ${because}, and the only login that could take it needs your yes.`,
      );
    // Asked already for this ferret on this login, by whichever trigger saw it first: one approval, not two.
    if (proposedFrom(memory, subject)) return { memory, moved: false };
    // ONE question per source login, not one per ferret: the owner already holds one (open, or answered No) about a ferret of this
    // login, or this very look asked one. The others stay quiet where they are and are found again at the next look.
    const held = this.limiter.mayAsk(subject.agent)
      ? questionAboutLogin(memory, subject, nowMs, this.lookSubjects)
      : 'open';
    if (held !== undefined) return await this.waitsBehind(subject, config, wanted, memory, nowMs, because, held);
    this.cardTargets = config.autoMove.targets;
    // THE CARD IS DRAWN FROM A NUMBER READ JUST NOW: the logins that may be asked are asked again (once a minute for the whole Warden, as every
    // read), then the list of logins and the reason are made from what came back. A login the owner took out is never read for this.
    const seen = await this.freshForCard(subject, wanted, nowMs);
    const failed = this.justFailed.get(subject.id);
    const failedNow = failed !== undefined && nowMs - failed.atMs < FAILED_SAID_MS ? failed : undefined;
    // The login that just failed is never the one recommended: it stands at the end of the list, and the card is about the next. A login a move
    // just failed onto is so for EVERY ferret (for an hour, or until a move onto it worked), not only the one that failed.
    const recentlyFailed = (runtime: FleetRuntimeView): boolean => loginFailedNow(memory, runtime.credential.id, nowMs);
    const failedLogin =
      failedNow !== undefined && failedNow.struck !== false
        ? failedNow.login
        : seen === undefined
          ? undefined
          : this.loginRuntimes(subject, seen, wanted).find(recentlyFailed)?.wrapper;
    // The login the ferret STANDS on (it failed there, dead or alive) is no pick: the list offers another.
    const standsOnWanted = failedNow !== undefined && failedNow.login === wanted.wrapper;
    const target =
      (failedLogin === wanted.wrapper || standsOnWanted) && seen !== undefined
        ? (this.loginRuntimes(subject, seen, wanted).find(runtime => runtime.wrapper !== wanted.wrapper) ?? wanted)
        : wanted;
    const readingNow = subject.near === undefined && seen !== undefined ? noFreshReading(target, seen) : reading;
    this.lastCard.set(subject.id, {
      subject,
      target: wanted.wrapper,
      because,
      ...(reading === undefined ? {} : { reading }),
      ...(why === undefined ? {} : { why }),
    });
    const choices = seen === undefined ? undefined : this.loginChoices(subject, seen, target, failedLogin);
    const logins =
      choices === undefined || cameFrom === undefined
        ? choices
        : [
            ...choices.filter(login => login.wrapper !== cameFrom.login),
            {
              wrapper: cameFrom.login,
              // The login it left is full: the card says so, and when it fills again (not only "put it back").
              room:
                subject.resetAt !== undefined && subject.resetAt > nowMs
                  ? `full, fills again at ${dayTimeOf(subject.resetAt)}`
                  : (choices.find(login => login.wrapper === cameFrom.login)?.room ?? 'the login it left'),
              mark: 'put it back',
              back: true as const,
              ...(subject.resetAt !== undefined && subject.resetAt > nowMs ? { full: true as const } : {}),
              ...(failedNow?.struck === false ? { standsAlive: true as const } : {}),
            },
          ];
    // A reason that can pass by itself (a switch put back on, a number that came) marks the question: it is looked at again and goes away.
    const soft =
      why?.code === 'off' ||
      why?.code === 'address' ||
      why?.code === 'room' ||
      (why === undefined && readingNow !== undefined);
    // A Yes of this very episode that ran out leaves a closed question behind, which is never asked again: this one has a key of its own.
    const baseEpisode = `${proposalEpisode(memory, subject.id, episodeOf(subject, nowMs))}${why?.code === 'hour' ? HOUR_MARK : ''}${soft ? SOFT_MARK : ''}${failedNow === undefined ? '' : failedMark(failedNow.count)}`;
    const known = this.lookRanOut[subject.id];
    // The key counts only a Yes of THIS episode; the words say so for a day, whatever the episode (a limit with no reset time is a new episode every hour).
    const ranOut = known?.episode === bareEpisode(baseEpisode) ? known : undefined;
    const earlier = known !== undefined && nowMs - known.at < RAN_OUT_SAID_MS ? known : undefined;
    const proposal: MoveProposal = {
      sessionId: subject.id,
      from: subject.agent,
      to: target.wrapper,
      trigger: subject.trigger,
      episode: ranOut === undefined ? baseEpisode : `${baseEpisode}-w${String(ranOut.count)}`,
    };
    const pending = withSession(memory, subject.id, entry => ({
      ...entry,
      proposed: this.proposalIntent(
        proposal,
        nowMs,
        because,
        reading,
        cameFrom?.login,
        // The card says the login it left is full until its reset: after it, the card is drawn once more (see redrawWhenFilled).
        cameFrom !== undefined && subject.resetAt !== undefined && subject.resetAt > nowMs
          ? subject.resetAt
          : undefined,
      ),
    }));
    await this.ports.ledger.write(pending);
    const outcome = await this.ports
      .propose(
        proposal,
        because,
        readingNow,
        subject.trigger === 'login_ended'
          ? this.lookEnded.get(subject.agent)
          : (cameFrom?.others ?? Math.max(0, (this.lookAtLimit.get(subject.agent) ?? 1) - 1)),
        failedNow !== undefined
          ? (failedNow.words ?? `The move to ${failedNow.login} did not work: ${failedNow.reason}`)
          : earlier === undefined || earlier.over === true
            ? undefined
            : `Your earlier Yes ran out after ${String(APPROVED_WAIT_MINUTES)} minutes${earlier.jobs === undefined ? '' : `: its background jobs still ran (${earlier.jobs})`}.`,
        why,
        logins,
        cameFrom?.login,
      )
      .catch(error => ({ refused: failureMessage(error) }));
    if (outcome !== 'raised') {
      const detail = `Not moved although ${because}: it could not be proposed to you: ${outcome.refused}.`;
      await this.listFailed(subject.id, detail);
      return await this.holdAndLead(
        subject,
        pending,
        nowMs,
        'proposal_raise_failed',
        detail,
        {
          kind: 'move_rejected',
          from: subject.agent,
          to: target.wrapper,
          because,
          why: { code: 'proposal_refused', reason: outcome.refused },
          ...resetFacts(subject, config, nowMs),
        },
        'failed',
      );
    }
    this.limiter.asking(subject.agent);
    this.lookPlaced.set(target.credential.id, (this.lookPlaced.get(target.credential.id) ?? 0) + 1);
    await this.ports.proposed?.(subject.id).catch(() => undefined);
    this.ports.journal.record('fleet.warden_move_proposed', {
      sessionId: subject.id,
      from: subject.agent,
      to: target.wrapper,
      trigger: subject.trigger,
    });
    // The lead learns why the ferret was not moved: the owner holds the approval, so it is the lead alone who is told.
    await this.toLead(
      subject.id,
      `${subject.agent}->${target.wrapper}:${bareEpisode(proposal.episode)}`,
      {
        kind: 'move_rejected',
        from: subject.agent,
        to: target.wrapper,
        because,
        why:
          why !== undefined && why.code !== 'off' && why.code !== 'room'
            ? { code: 'not_allowed', asked: why.code }
            : reading === undefined
              ? { code: 'not_allowed' }
              : { code: 'no_fresh_reading', reading },
        ...resetFacts(subject, config, nowMs),
      },
      false,
      proposalKey(proposal),
      undefined,
      // The owner holds the question: this line is for the lead alone, also after they answered it (a closed question is no item to point at).
      true,
    );
    const told = this.hold(subject, memory, nowMs, 'proposed', proposedLine(proposal, because, reading));
    const remembered = withSession(told.memory, subject.id, entry => ({
      ...entry,
      proposed: sessionMemory(pending, subject.id).proposed,
    }));
    return {
      ...told,
      raised: true as const,
      memory: (await this.resolveApproval(remembered, subject.id, subject.agent)) ?? remembered,
    };
  }

  /**
   * The facts a card is made from: the logins the Warden may read are asked for a fresh number first (never one the owner took out, never the
   * terminal's own sign-in, at most once a minute for the whole Warden), then the facts are read again. `undefined` when they cannot be read:
   * the card is then the plain yes or no it always was.
   */
  private async freshForCard(
    subject: AutoMoveSubject,
    target: FleetRuntimeView,
    nowMs: number,
  ): Promise<PackFleetFacts | undefined> {
    try {
      let facts = await this.ports.facts();
      const ids = [
        ...new Set(
          this.loginRuntimes(subject, facts, target)
            .filter(
              runtime =>
                !isTerminalLogin(runtime, facts) &&
                facts.credentials.find(row => row.id === runtime.credential.id)?.allowAutoMove === true &&
                noFreshReading(runtime, facts) !== undefined,
            )
            .map(runtime => runtime.credential.id),
        ),
      ];
      if (
        ids.length > 0 &&
        this.ports.refreshNumbers !== undefined &&
        nowMs - this.lastNumbersMs >= NUMBERS_MIN_GAP_MS
      ) {
        this.lastNumbersMs = nowMs;
        await this.askNumbers(ids);
        facts = await this.ports.facts();
      }
      return facts;
    } catch {
      return undefined;
    }
  }

  /** Every login that could take this ferret (a taken-out one too), never the terminal's own sign-in; the one the Warden would take is among them. */
  private loginRuntimes(
    subject: AutoMoveSubject,
    facts: PackFleetFacts,
    target: FleetRuntimeView,
  ): readonly FleetRuntimeView[] {
    const ranked = rankMoveTargets({
      source: subject,
      facts,
      // The owner's own list of targets (when they wrote one) is a hard list: no other login stands on the card.
      targets: this.cardTargets,
      // A login with nothing left takes no place on the card (a login under the room the settings ask for does).
      minHeadroomPercent: NOTHING_LEFT_PERCENT,
      ...(subject.trigger === 'login_ended' ? { trigger: 'login_ended' as const } : {}),
    });
    const ready = withoutTerminal(ranked.ready, facts);
    return ready.some(runtime => runtime.wrapper === target.wrapper) ? ready : [target, ...ready];
  }

  /** The logins a card lists, the one the Warden would take first and most room after it; a taken-out login is marked, and may be chosen. */
  private loginChoices(
    subject: AutoMoveSubject,
    facts: PackFleetFacts,
    target: FleetRuntimeView,
    failedLogin?: string,
  ): readonly LoginChoice[] {
    const rows = this.loginRuntimes(subject, facts, target);
    // The login that failed is the LOGIN (its credential), whichever of its runtimes a line names: the one that failed stands for it when it is listed.
    const failedCredential =
      failedLogin === undefined
        ? undefined
        : facts.runtimes.find(runtime => runtime.wrapper === failedLogin)?.credential.id;
    const isFailed = (runtime: FleetRuntimeView): boolean =>
      runtime.wrapper === failedLogin || (failedCredential !== undefined && runtime.credential.id === failedCredential);
    const ordered = [
      ...rows.filter(runtime => runtime.wrapper === target.wrapper),
      ...rows.filter(runtime => runtime.wrapper !== target.wrapper && !isFailed(runtime)),
      ...rows.filter(runtime => runtime.wrapper !== target.wrapper && runtime.wrapper === failedLogin),
      ...rows.filter(
        runtime => runtime.wrapper !== target.wrapper && runtime.wrapper !== failedLogin && isFailed(runtime),
      ),
    ];
    // Two runtimes of ONE login are one line: the first (the one the Warden would take) stands.
    const seen = new Set<string>();
    const once = ordered.filter(runtime => {
      if (seen.has(runtime.credential.id)) return false;
      seen.add(runtime.credential.id);
      return true;
    });
    // A number that is too old to say how much is left never wins the most room over a fresh one, however big it was.
    const leftOf = (runtime: FleetRuntimeView): number =>
      noFreshReading(runtime, facts) !== undefined ? -1 : (leftPercentOf(runtime, facts) ?? -1);
    const most = once.reduce((top, runtime) => (leftOf(runtime) > leftOf(top) ? runtime : top), once[0] ?? target);
    return once.map(runtime => ({
      wrapper: runtime.wrapper,
      room: roomWords(runtime, facts),
      ...(isFailed(runtime)
        ? { mark: JUST_FAILED }
        : facts.credentials.find(row => row.id === runtime.credential.id)?.allowAutoMove === true
          ? {}
          : { mark: TAKEN_OUT }),
      ...(runtime.wrapper === target.wrapper && !isFailed(runtime) ? { best: true as const } : {}),
      ...(runtime.wrapper === most.wrapper && leftOf(runtime) >= 0 ? { mostRoom: true as const } : {}),
    }));
  }

  private proposalIntent(
    proposal: MoveProposal,
    nowMs: number,
    because: string,
    reading?: string,
    limitLogin?: string,
    fullUntilMs?: number,
  ): NonNullable<AutoMoveSessionMemory['proposed']> {
    const raiseKey = proposalKey(proposal);
    if (raiseKey === undefined) throw new Error('its login names cannot be written into an approval');
    return {
      at: isoFromMs(nowMs),
      from: proposal.from,
      ...(limitLogin === undefined ? {} : { limitLogin }),
      ...(fullUntilMs === undefined ? {} : { fullUntil: isoFromMs(fullUntilMs) }),
      // Asked AT a limit (its words do not say it is only near one, and no card after a failed move): written with the question.
      ...(proposal.trigger === 'rate_limited' && limitLogin === undefined && !nearBecause(because)
        ? { atLimit: true as const }
        : {}),
      trigger: proposal.trigger,
      raiseKey,
      because,
      ...(reading === undefined ? {} : { reading }),
    };
  }

  /**
   * A question that was asked ONLY because the hour after the notice ran (its key says so, and its own words say that the Warden goes on without an answer)
   * is taken back once that hour is over and the pair is allowed. The question goes FIRST and is read again: only when it is closed with no word of the
   * owner's on it does the ferret go on to the ordinary judgement, so a No (or a Yes) given in that very moment counts. Anything unread leaves it standing.
   */
  private async takeBackAfterTheHour(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    wave: Wave | undefined,
    config: WardenConfig,
  ): Promise<AutoMoveMemory> {
    const asked = sessionMemory(memory, subject.id).proposed;
    if (asked?.askId === undefined || asked.rejected === true || asked.from !== subject.agent) return memory;
    const soft = askedSoftly(asked.raiseKey);
    if ((!askedInTheHour(asked.raiseKey) && !soft) || this.ports.withdraw === undefined) return memory;
    const facts = wave?.facts ?? (await this.ports.facts());
    // The hour's question waits for its hour; a question asked for a reason that can pass by itself waits for the reason to pass (the pair is allowed).
    if (!soft && (facts.movesFrom === undefined || nowMs < facts.movesFrom)) return memory;
    const to = proposalOfKey(asked.raiseKey)?.to;
    const target = facts.runtimes.find(runtime => runtime.wrapper === to);
    if (target === undefined || allowedMove(facts, subject.agent, target) === undefined) return memory;
    // A question asked because no login had the room the settings ask for is taken back only once THE LOGIN of the question has it: taking it back
    // while there is still too little would ask the same question again at the next look, a new card each time.
    // The same goes for a number that is too old to say how much is left: the asking would ask again, so the card stays until a fresh number comes.
    if (
      soft &&
      (headroomRefusal(target, facts, config.autoMove.minHeadroomPercent) !== undefined ||
        noFreshReading(target, facts) !== undefined)
    )
      return memory;
    await this.ports.withdraw(subject.id, asked.from, asked.askId).catch(() => undefined);
    const seen = await this.ports.approvals(subject.id, asked.from, 0, asked.askId);
    if (seen.approval !== undefined)
      return withSession(memory, subject.id, current => ({
        ...current,
        proposed: keepLimitLogin(seen.approval, current.proposed),
      }));
    if (seen.open > 0 || seen.answeredYes !== undefined) return memory;
    // The next question of this ferret has a key of its own (the stay's start is in it): Asks would answer the old key with the closed one.
    return withSession(memory, subject.id, current => {
      const { proposed: _closed, ...rest } = current;
      return { ...rest, stay: { from: asked.from, since: isoFromMs(nowMs) } };
    });
  }

  /** Read exact identity and original time. Unknown never grants a move, even when both logins are marked. */
  private async resolveApproval(
    memory: AutoMoveMemory,
    sessionId: string,
    from: string,
  ): Promise<AutoMoveMemory | undefined> {
    try {
      const entry = sessionMemory(memory, sessionId);
      // Scan every stay: a delayed snapshot must never scope away an owner No.
      if (entry.proposed?.askId !== undefined) await this.ports.approvals(sessionId, from, 0, entry.proposed.askId);
      let seen = await this.ports.approvals(sessionId, from, 0);
      let reconciled = false;
      if ((seen.open > 0 || seen.rejected) && seen.approval === undefined)
        throw new Error('the approval identity is unknown');
      if (!seen.rejected && entry.proposed?.rejected === true)
        throw new Error('the recorded owner No could not be resolved to an approval');
      if (
        seen.approval === undefined &&
        entry.proposed?.askId === undefined &&
        entry.proposed?.raiseKey !== undefined
      ) {
        const proposal = proposalOfKey(entry.proposed.raiseKey);
        if (proposal === undefined || proposal.sessionId !== sessionId || proposal.from !== from)
          throw new Error('the pending approval key has a different identity');
        // Replaying the SAME raise is idempotent, including a crash before Asks committed it. No question is put while a hold stands
        // that the owner's Approve would meet too (a card, a permission question, a side terminal): the raise waits, as the first one would.
        const outcome =
          (await this.holdNow(sessionId, proposal.trigger === 'login_ended', 'ignored')) !== undefined
            ? ('held' as const)
            : await this.ports
                .propose(proposal, entry.proposed.because ?? 'the ferret needs another login', entry.proposed.reading)
                .catch(error => ({ refused: failureMessage(error) }));
        if (outcome === 'raised') {
          seen = await this.ports.approvals(sessionId, from, 0);
          reconciled = true;
        }
      }
      if ((seen.open > 0 || seen.rejected) && seen.approval === undefined)
        throw new Error('the approval identity is unknown');
      if (seen.approval !== undefined)
        return withSession(memory, sessionId, current => ({
          ...current,
          proposed: keepLimitLogin(seen.approval, current.proposed),
        }));
      // An exact pending raise is replayed until reconciled; a resolved non-owner Clear is no veto.
      if (entry.proposed !== undefined && (entry.proposed.askId !== undefined || reconciled))
        return withSession(memory, sessionId, current => {
          const { proposed: _gone, ...rest } = current;
          return rest;
        });
      return memory;
    } catch (error) {
      this.ports.journal.record('fleet.warden_move_approvals_unread', { sessionId, reason: failureMessage(error) });
      return undefined;
    }
  }

  /**
   * The owner approved a proposal: make the move now, under the same lock and the same safety checks as any move (an input
   * card open on the ferret, background jobs, the move's own preflight), and only if it is still on the login it was
   * proposed from and the target is still ready. Every refusal is the sentence the owner reads; the approval then stays open.
   */
  async approve(
    proposal: MoveProposal,
    config: WardenConfig,
    nowMs: number,
    askId: string,
    /** The login the owner picked in a choice card: it, not the one the key names, is where the ferret goes. */
    chosen?: string,
    /** The switch "and the other ferrets on this login too": the Yes holds for every ferret of this limit, as one for an ended login does. */
    everyone = false,
  ): Promise<'moved' | 'waiting' | { readonly refused: string }> {
    let failure: LeadCause | undefined;
    /** The refusal is about the LOGIN (it cannot take the ferret, or the move did not take): only then it is marked on the card. One about the ferret (its box, a question open on it) is only said. */
    let aboutLogin = false;
    /** The pick landed and failed, and the card comes back by itself: what the owner reads where they pressed is one short line. */
    let drewCard: string | undefined;
    const result = await this.exclusive<'moved' | 'waiting' | { readonly refused: string }>(async () => {
      try {
        if (!askId) return { refused: 'the answering approval identity is missing, so it was not moved' };
        const current = await this.ports.agentOf(proposal.sessionId);
        if (current === undefined) return { refused: 'that ferret is gone, so it was not moved' };
        if (current !== proposal.from) return { refused: `it is no longer on ${proposal.from}, so it was not moved` };
        // The owner's Yes: a page asks nothing, everything else of the owner's still holds.
        const blocked = await this.holdNow(proposal.sessionId, proposal.trigger === 'login_ended', 'ignored');
        if (blocked !== undefined) return { refused: notMovedYet(blocked) };
        if (proposal.trigger === 'login_ended' && (await this.nothingToResume(proposal.sessionId)))
          return { refused: `not moved: ${noConversationWords(proposal.from)}` };
        const plan = await this.approvedPlan(chosen === undefined ? proposal : { ...proposal, to: chosen });
        if ('refused' in plan) {
          aboutLogin = true;
          return plan;
        }
        const { subject, target, trigger } = plan;
        const memory = observeStay(await this.load(), proposal.sessionId, current, nowMs);
        const result = await this.carryOut(
          subject,
          config,
          memory,
          nowMs,
          target,
          await this.proposalBecause(proposal),
          askId,
          true,
          { episode: bareEpisode(proposal.episode), near: await this.askedAboutNear(proposal, askId) },
        );
        failure = result.failure;
        aboutLogin = result.action?.outcome === 'failed' && result.drew !== true;
        drewCard = sessionMemory(result.memory, proposal.sessionId).landed?.reason;
        const settled =
          (result.moved || result.waiting === true) && (trigger === 'login_ended' || everyone)
            ? withLoginYes(
                result.memory,
                loginYesKey(
                  sessionMemory(memory, proposal.sessionId).proposed?.limitLogin ?? proposal.from,
                  bareEpisode(proposal.episode),
                ),
                chosen ?? proposal.to,
                nowMs,
              )
            : result.memory;
        if (!sameMemory(settled, memory))
          await this.ports.ledger.write(settled, result.action === undefined ? [] : [result.action]);
        if (result.waiting === true) return 'waiting';
        return result.moved ? 'moved' : { refused: result.refused ?? result.action?.detail ?? 'it was not moved' };
      } catch (error) {
        return { refused: `not moved: ${failureMessage(error)}` };
      }
    });
    // A pick that did not take: the same card comes back at once with the reason in one line and that login marked "just failed".
    if (result !== 'moved' && result !== 'waiting' && chosen !== undefined && aboutLogin)
      this.cardBack(proposal, askId, chosen, result.refused, nowMs, config);
    // The owner reads the refusal where they approved it; the lead is told it too, so it knows the move did not happen.
    if (result !== 'moved' && result !== 'waiting')
      await this.toLead(
        proposal.sessionId,
        `${proposal.from}->${proposal.to}:${proposal.episode}:approve`,
        failure ?? {
          kind: 'move_rejected',
          from: proposal.from,
          to: proposal.to,
          because: await this.proposalBecause(proposal),
          why: { code: 'refused', reason: result.refused, approved: true },
        },
        false,
        undefined,
        undefined,
        // The owner has the question (the card that comes back says it): the lead is told, and no second line stands on their list for the same ferret.
        drewCard !== undefined || (chosen !== undefined && aboutLogin),
      );
    // A card has no Approve on it: a hold that says "press Approve again" says "pick again" there. A pick that did not take says so in one short line:
    // the new card (drawn a moment later) holds the reason and what to do, so the red text has no "stop and resume it".
    if (chosen !== undefined && result !== 'moved' && result !== 'waiting')
      return {
        refused:
          drewCard !== undefined
            ? `The move to ${clipAtWord(chosen, 60)} did not take: ${clipAtWord(drewCard, 110)}. The list comes back in a moment.`
            : result.refused.replace('press Approve again', 'pick again'),
      };
    return result;
  }

  /** A move landed and failed: a moment later (the answer being applied has ended) the card is drawn from where the ferret stands. */
  private afterLanded(sessionId: string, config: WardenConfig, nowMs: number): void {
    this.ports.after?.(FAILED_REDRAW_MS, () => {
      void this.exclusive(async () => await this.drawLanded(sessionId, config, nowMs + FAILED_REDRAW_MS)).catch(
        () => undefined,
      );
    });
  }

  /**
   * The card with the logins, drawn from where a ferret stands after a move that LANDED and failed (its ledger says so: `landed`). Called a moment
   * after the failure and at every look, so a miss (the facts did not answer, Ferretry started again) is tried again; after three misses the owner is told
   * on the notice, as before there was a card. The old card (if the person pressed) goes after the new one stands. The others of the limit stay tied to the
   * login the limit was on.
   */
  private async drawLanded(sessionId: string, config: WardenConfig, nowMs: number): Promise<void> {
    const memory = await this.load();
    const entry = sessionMemory(memory, sessionId);
    const landed = entry.landed;
    if (landed === undefined) return;
    const drop = (from: AutoMoveMemory): AutoMoveMemory =>
      withSession(from, sessionId, current => {
        const { landed: _done, ...rest } = current;
        return rest;
      });
    const subject = landed.subject as AutoMoveSubject;
    const miss = async (why: string): Promise<void> => {
      const tries = landed.tries + 1;
      this.ports.journal.record('fleet.warden_landed_card_missed', { sessionId, why, tries });
      if (tries < 3) {
        await this.ports.ledger.write(
          withSession(memory, sessionId, current => ({ ...current, landed: { ...landed, tries } })),
        );
        return;
      }
      await this.tell(
        subject,
        `Moving ${sessionId} failed`,
        `Tried to move it from ${subject.agent}, and the move did not take: ${landed.reason}. It stands on ${landed.on} now, and no question could be drawn.`,
        undefined,
        { kind: 'failed' },
      );
      await this.ports.ledger.write(drop(memory));
    };
    const current = await this.ports.agentOf(sessionId).catch(() => undefined);
    // It is no longer there (put back, moved on by a person): nothing to ask.
    if (current !== undefined && current !== landed.on) {
      await this.ports.ledger.write(drop(memory));
      return;
    }
    // A card from where it stands is open: done.
    const standing = entry.proposed;
    // A card of the same kind that stands is enough, unless it is the very one this redraw is to replace (a pick on it was refused).
    if (
      standing?.limitLogin !== undefined &&
      standing.rejected !== true &&
      standing.from === landed.on &&
      (landed.oldAskId === undefined || standing.askId !== landed.oldAskId)
    ) {
      await this.ports.ledger.write(drop(memory));
      return;
    }
    if (current === undefined) return await miss('the login it stands on could not be read');
    const facts = await this.ports.facts().catch(() => undefined);
    if (facts === undefined) return await miss('the logins could not be read');
    const hereRuntime = facts.runtimes.find(runtime => runtimeNamed(runtime, current));
    const here: AutoMoveSubject = { ...subject, agent: current };
    const cameFrom = facts.runtimes.find(runtime => runtimeNamed(runtime, subject.agent));
    this.cardTargets = config.autoMove.targets;
    const wanted =
      (hereRuntime === undefined ? undefined : this.loginRuntimes(here, facts, hereRuntime)[0]) ?? cameFrom;
    if (wanted === undefined) return await miss('no login to ask about');
    const before = this.justFailed.get(sessionId);
    this.justFailed.set(sessionId, {
      login: landed.on,
      reason: landed.reason,
      count: (before?.count ?? 0) + 1,
      atMs: nowMs,
      struck: landed.struck === true,
      words:
        landed.words ??
        (landed.struck === true
          ? `${landed.on} did not start.`
          : `It stands on ${landed.on} now and was not handed its turn.`),
    });
    const cleared = withSession(memory, sessionId, current2 => {
      const { proposed: _closed, held: _held, ...rest } = current2;
      // The ferret stands on another login now: its stay there begins here, or the answer to this card would be read as one of an older stay.
      return { ...rest, stay: { from: current, since: isoFromMs(nowMs) } };
    });
    this.limiter.begin();
    const drawn = await this.propose(here, config, wanted, cleared, nowMs, landed.because, undefined, undefined, {
      login: subject.agent,
      others: landed.others,
    });
    if (drawn.raised !== true)
      return await miss(drawn.action?.detail ?? 'the question was not raised (held, or Asks refused it)');
    // The card that is replaced was asked from the login the ferret stood on then: the first one from the login of the limit, one drawn after a failure
    // from where the ferret stands. Asks closes a question by the login AND the id, so both are named.
    if (landed.oldAskId !== undefined)
      for (const from of new Set([subject.agent, landed.on]))
        await this.ports.withdraw?.(sessionId, from, landed.oldAskId).catch(() => undefined);
    await this.ports.ledger.write(drop(drawn.memory), drawn.action === undefined ? [] : [drawn.action]);
  }

  /**
   * The card of a pick that failed is taken back and drawn again at the next look: the reason in one line, the login marked. A moment later, so the
   * answer being applied has ended (its own question stays open meanwhile and shows the refusal where it was pressed).
   */
  /** The note a card is drawn again from: where the ferret stands, what failed and the login the limit is on. */
  private landedAgain(
    lastOf: Pick<LastCard, 'subject' | 'because'>,
    on: string,
    limitLogin: string,
    reason: string,
    words: string | undefined,
    struck: boolean,
    oldAskId: string | undefined,
    nowMs: number,
  ): NonNullable<AutoMoveSessionMemory['landed']> {
    // The card was drawn for the ferret where it stands; the login the limit is on is where it came from.
    const sub = { ...lastOf.subject, agent: limitLogin };
    return {
      on,
      reason,
      because: lastOf.because,
      at: isoFromMs(nowMs),
      tries: 0,
      others: Math.max(0, (this.lastAtLimit.get(sub.agent) ?? 1) - 1),
      // No number read back yet: the field is left out (the file's schema wants a letter in it, or the whole file is unreadable).
      ...(oldAskId === undefined || oldAskId === '' ? {} : { oldAskId }),
      ...(words === undefined ? {} : { words }),
      ...(struck ? { struck: true as const } : {}),
      subject: {
        id: sub.id,
        agent: sub.agent,
        harness: sub.harness,
        ...(sub.model === undefined ? {} : { model: sub.model }),
        ...(sub.effort === undefined ? {} : { effort: sub.effort }),
        mode: sub.mode,
        ...(sub.name === undefined ? {} : { name: sub.name }),
        trigger: sub.trigger,
        ...(sub.resetAt === undefined ? {} : { resetAt: sub.resetAt }),
      },
    };
  }

  /**
   * The card after a failed move says that the login the ferret left is full until its reset, and gives no way back to it. At a look after that
   * reset the card is drawn once more, now with "put it back" as a pick, once: it would otherwise say something untrue from then on.
   */
  private async redrawWhenFilled(
    memory: AutoMoveMemory,
    fleet: readonly WardenSessionView[],
    config: WardenConfig,
    nowMs: number,
  ): Promise<AutoMoveMemory> {
    let next = memory;
    for (const [id, session] of Object.entries(memory.sessions)) {
      const asked = session.proposed;
      if (asked?.fullUntil === undefined || asked.limitLogin === undefined || asked.rejected === true) continue;
      const until = instantMs(asked.fullUntil);
      if (until === undefined || until > nowMs) continue;
      // Once: whatever happens below, the mark is taken off the question.
      const unmarked = (from: AutoMoveMemory): AutoMoveMemory =>
        withSession(from, id, current => {
          if (current.proposed === undefined) return current;
          const { fullUntil: _filled, ...rest } = current.proposed;
          return { ...current, proposed: rest };
        });
      const gaveUp = async (why: string): Promise<void> => {
        this.ports.journal.record('fleet.warden_card_back_gave_up', { sessionId: id, why });
        next = unmarked(next);
        await this.ports.ledger.write(next);
      };
      // After Ferretry started again the card drawn last is not kept in memory: it is made anew from the ferret and from what the question says.
      const view = fleet.find(each => each.config.id === id);
      const kept = this.lastCard.get(id);
      const made = view === undefined ? undefined : subjectOf(view, 'rate_limited');
      const lastOf =
        kept ??
        (made === undefined ? undefined : { subject: made, because: asked.because ?? 'the ferret is at its limit' });
      if (lastOf === undefined) {
        await gaveUp('the ferret could not be read, so the question is not drawn once more');
        continue;
      }
      const failed = this.justFailed.get(id);
      const landed = this.landedAgain(
        lastOf,
        asked.from,
        asked.limitLogin,
        failed?.reason ?? 'it did not start',
        failed?.words ?? `It stands on ${asked.from} now.`,
        failed?.struck === true,
        asked.askId,
        nowMs,
      );
      // The note and the taking off of the mark are ONE write: a card that cannot be drawn is then counted by the note (three misses, one notice), not started anew.
      next = withSession(unmarked(next), id, current => ({ ...current, landed }));
      await this.ports.ledger.write(next);
      await this.drawLanded(id, config, nowMs);
      next = await this.load();
    }
    return next;
  }

  private cardBack(
    proposal: MoveProposal,
    askId: string,
    login: string,
    reason: string,
    nowMs: number,
    config: WardenConfig,
  ): void {
    const before = this.justFailed.get(proposal.sessionId);
    const struckBefore = before?.struck === true;
    this.justFailed.set(proposal.sessionId, {
      login,
      reason: clipAtWord(reason, 160),
      count: (before?.count ?? 0) + 1,
      atMs: nowMs,
    });
    // Never an end with no card and no word: each place where the card is not drawn leaves one line in the journal saying which.
    const gaveUp = (why: string): void =>
      this.ports.journal.record('fleet.warden_card_back_gave_up', { sessionId: proposal.sessionId, why });
    this.ports.after?.(FAILED_REDRAW_MS, () => {
      void this.exclusive(async () => {
        const memory = await this.load();
        const asked = sessionMemory(memory, proposal.sessionId).proposed;
        if (asked?.askId !== askId) return gaveUp('the question is another one now');
        if (asked.rejected === true) return gaveUp('the owner said no');
        if ((await this.ports.agentOf(proposal.sessionId)) !== proposal.from)
          return gaveUp('the ferret is on another login');
        // The card drawn after a move failed comes back the way it was drawn (with where the ferret stands, "put it back" and the others of the limit).
        const lastOf = this.lastCard.get(proposal.sessionId);
        if (asked.limitLogin !== undefined && lastOf !== undefined) {
          const landedAgain = this.landedAgain(
            lastOf,
            proposal.from,
            asked.limitLogin,
            clipAtWord(reason, 160),
            `The move to ${clipAtWord(login, 60)} did not work: ${clipAtWord(reason, 110)}`,
            struckBefore,
            askId,
            nowMs,
          );
          await this.ports.ledger.write(
            withSession(memory, proposal.sessionId, cur => ({ ...cur, landed: landedAgain })),
          );
          await this.drawLanded(proposal.sessionId, config, nowMs + FAILED_REDRAW_MS);
          return;
        }
        // The card comes back at once, drawn for this ferret alone (a sweep is minutes away): the person has just pressed and sits in front of it.
        // The new card is raised FIRST and the old one taken away after it stands, so nobody sees an empty place between the two.
        const last = this.lastCard.get(proposal.sessionId);
        if (last === undefined) return gaveUp('no question was drawn before');
        const seen = await this.ports.approvals(proposal.sessionId, proposal.from, 0, askId).catch(() => undefined);
        if (seen === undefined || seen.open !== 1 || seen.answeredYes !== undefined)
          return gaveUp('the question is not open exactly once any more');
        const facts = await this.ports.facts();
        const target = facts.runtimes.find(runtime => runtime.wrapper === last.target);
        if (target === undefined) return gaveUp('the login it was drawn for is not there any more');
        const cleared = withSession(memory, proposal.sessionId, current => {
          // The failed pick's note ("held") goes too: the card is asked again, it is not a ferret to leave alone.
          // The stay stays as it was: the new card has the old one's episode, and only its failure mark is new.
          const { proposed: _closed, held: _held, ...rest } = current;
          return rest;
        });
        this.limiter.begin();
        const drawn = await this.propose(
          last.subject,
          config,
          target,
          cleared,
          nowMs + FAILED_REDRAW_MS,
          last.because,
          last.reading,
          last.why ?? offWhy(facts, last.subject.agent, target) ?? askedWhy(facts, last.subject.agent, target),
        );
        // Not raised (held, refused): the old card stands as it was. The answer of the raise says it, not the ledger (it wrote its intent first).
        if (drawn.raised !== true) return;
        await this.ports.withdraw?.(proposal.sessionId, proposal.from, askId).catch(() => undefined);
        if (!sameMemory(drawn.memory, memory))
          await this.ports.ledger.write(drawn.memory, drawn.action === undefined ? [] : [drawn.action]);
      }).catch(() => undefined);
    });
  }

  /** The file of the owner's Yes that wait for jobs; `undefined` without the port, or when it cannot be read (ONE line in the journal per fault). */
  private async waitsNow(): Promise<ApprovedWaitsFile | undefined> {
    const { waits } = this.ports;
    if (waits === undefined) return undefined;
    try {
      const file = await waits.read();
      this.waitsUnread = false;
      return file;
    } catch (error) {
      if (!this.waitsUnread)
        this.ports.journal.record('fleet.warden_approved_waits_unread', { message: failureMessage(error) });
      this.waitsUnread = true;
      return undefined;
    }
  }

  /** Whether the open question the owner answered was asked for a ferret NEAR its limit: its first line says so (the note a move carries does not). */
  private async askedAboutNear(proposal: MoveProposal, askId: string): Promise<boolean> {
    if (proposal.trigger !== 'rate_limited') return false;
    const seen = await this.ports.approvals(proposal.sessionId, proposal.from, 0, askId).catch(() => undefined);
    return seen?.approval?.because !== undefined && nearBecause(seen.approval.because);
  }

  /** One atomic change of the file of waiting Yes. Throws when it cannot be written. */
  private async keepWaits(change: (file: ApprovedWaitsFile) => ApprovedWaitsFile): Promise<void> {
    await this.ports.waits?.update(change);
  }

  /** Whether a limit a Yes was given for is over, from proof other than its reset (the caller looks at that first); anything unknown says no (the Yes keeps waiting inside its 60 minutes). */
  private async limitIsOver(id: string, wait: ApprovedWait, config: WardenConfig, nowMs: number): Promise<boolean> {
    if (wait.near === true) {
      // A ferret near its limit that works (a job ended, so it started a turn) or whose number is unknown proves nothing: only a young number under the threshold does.
      const facts = await this.ports.facts();
      const own = facts.runtimes.find(runtime => runtimeNamed(runtime, wait.from));
      const reading = own === undefined ? undefined : nearReadingOf(own, facts);
      return reading !== undefined && reading.usedPercent < nearLimitPercentOf(config.autoMove);
    }
    // A ferret AT its limit reads "running" for some seconds after a job ends, until the limit answers again: five minutes of work are the proof.
    if (wait.workedSince === undefined) {
      await this.markWorked(id, nowMs);
      return false;
    }
    return nowMs - wait.workedSince >= WORKED_ON_PROOF_MS;
  }

  private async markWorked(sessionId: string, at: number | undefined): Promise<void> {
    await this.keepWaits(file => {
      const wait = file.waits[sessionId];
      if (wait === undefined) return file;
      const { workedSince: _was, ...rest } = wait;
      return { ...file, waits: { ...file.waits, [sessionId]: at === undefined ? rest : { ...rest, workedSince: at } } };
    });
  }

  /** The mark that a move is being made now (`at`), or none: written BEFORE the move, so a crash is never followed by a blind repeat. */
  private async markMaking(sessionId: string, at: number | undefined): Promise<void> {
    await this.keepWaits(file => {
      const wait = file.waits[sessionId];
      if (wait === undefined) return file;
      const { making: _was, ...rest } = wait;
      return { ...file, waits: { ...file.waits, [sessionId]: at === undefined ? rest : { ...rest, making: at } } };
    });
  }

  /** From when the jobs in the way may be stopped, or why they never are. What cannot be known stops none. */
  private async jobsStopped(
    config: WardenConfig,
  ): Promise<{ readonly from: number } | { readonly from: undefined; readonly never: string }> {
    const never = (why: string) => ({ from: undefined, never: why });
    if (!config.autoMove.forceStopBackground)
      return never('warden.yaml does not let the Warden stop them (autoMove.forceStopBackground).');
    if (this.ports.stopsJobs?.() === false) return never("This ferret's jobs cannot be stopped one by one.");
    if (this.ports.stopsJobsFrom === undefined) return { from: 0 };
    const from = await this.ports.stopsJobsFrom().catch(() => undefined);
    return from === undefined
      ? never('The Warden stops such jobs only an hour after the notice that says so, and that one does not stand yet.')
      : { from };
  }

  /** The stopped jobs as they may be kept and told: masked, since a command can carry a credential. A mask that fails keeps the program alone. */
  private async maskedJobs(jobs: readonly AgentJob[]): Promise<readonly StoppedJob[]> {
    const mask = this.ports.mask ?? (async (command: string) => command);
    return await Promise.all(
      jobs.map(async ({ pid, command }) => {
        const shown = await mask(command).catch(() => programOf({ pid, command }));
        return { pid, command: shown, ...(shown === command ? {} : { masked: true as const }) };
      }),
    );
  }

  /**
   * The owner's Yes met a running background job: it is written to the file of waiting Yes BEFORE the Yes is answered (a Yes that cannot
   * be written is refused as ever, and the approval stays open), and the move is made by a later look once the jobs are gone.
   */
  private async holdYesForJobs(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    target: FleetRuntimeView,
    because: string,
    askId: string,
    jobs: readonly AgentJob[],
    yes: { readonly episode: string; readonly near?: boolean; readonly resume?: ApprovedWait },
  ): Promise<Considered> {
    // Carried on from its wait: still waiting, nothing said (a look says a thing only when something changed).
    if (yes.resume !== undefined) return { memory, moved: false, waiting: true };
    const entry: ApprovedWait = {
      at: nowMs,
      askId,
      from: subject.agent,
      to: target.wrapper,
      trigger: subject.trigger,
      episode: yes.episode,
      because: because.slice(0, 512) || 'it needs another login',
      // What the Yes was given for: the question's own words say a ferret near its limit, the episode ("r<reset>") the reset of a full one.
      ...(yes.near === true ? { near: true } : {}),
      ...(resetOfEpisode(yes.episode) === undefined ? {} : { resetsAt: resetOfEpisode(yes.episode) as number }),
    };
    await this.keepWaits(file => {
      if (file.waits[subject.id] !== undefined) throw new Error('it already waits to be moved for a Yes you gave');
      return { ...file, waits: { ...file.waits, [subject.id]: entry } };
    });
    // For a login that ended there is no time limit: the Yes holds for all its ferrets, and they can do nothing else.
    const detail = `Your Yes is taken. It moves to ${target.wrapper} as soon as its background jobs end${subject.trigger === 'login_ended' ? '' : ` (at most ${String(APPROVED_WAIT_MINUTES)} minutes)`}: ${jobList(jobs)}.`;
    return { ...this.hold(subject, memory, nowMs, 'waits_for_jobs', detail), moved: false, waiting: true };
  }

  /**
   * Carries on the owner's Yes that wait for jobs, once per look, under the mover's lock, every fact read now. A wait ENDS (one row that says
   * why, the entry taken out) when the ferret is gone or was moved by a person, when the Yes is 60 minutes old, when a No came after it, when
   * its limit is over, or when the move cannot succeed. It MOVES the ferret when its jobs are gone and the same checks hold. Anything unknown
   * keeps it waiting (within its 60 minutes) and moves nothing. The ferrets still waiting are left to this and to nothing else.
   */
  private async continueWaits(
    file: ApprovedWaitsFile | undefined,
    subjects: readonly AutoMoveSubject[],
    fleet: readonly WardenSessionView[],
    config: WardenConfig,
    nowMs: number,
    incoming: AutoMoveMemory,
  ): Promise<{
    readonly memory: AutoMoveMemory;
    readonly actions: readonly WardenAction[];
    readonly moved: ReadonlySet<string>;
    readonly waiting: ReadonlySet<string>;
  }> {
    let memory = incoming;
    const actions: WardenAction[] = [];
    const moved = new Set<string>();
    const waiting = new Set<string>();
    if (file === undefined) return { memory, actions, moved, waiting };
    this.lookRanOut = file.ranOut;
    const live = new Set(fleet.map(view => view.config.id));
    // A Yes that ran out for a ferret that is gone is forgotten; for a ferret that is still here it is kept (its count keeps the next key new).
    const forgotten = Object.keys(file.ranOut).filter(id => !live.has(id) && file.waits[id] === undefined);
    if (forgotten.length > 0) {
      const kept = (stored: ApprovedWaitsFile['ranOut']): ApprovedWaitsFile['ranOut'] =>
        Object.fromEntries(Object.entries(stored).filter(([id]) => !forgotten.includes(id)));
      await this.keepWaits(current => ({ ...current, ranOut: kept(current.ranOut) })).catch(() => undefined);
      this.lookRanOut = kept(file.ranOut);
    }
    const atLimit = new Set(fleet.filter(view => view.state.status === 'rate_limited').map(view => view.config.id));
    for (const [id, wait] of Object.entries(file.waits)) {
      const note = async (detail: string, outcome: 'held' | 'done' = 'held'): Promise<void> => {
        const action: WardenAction = {
          at: isoFromMs(nowMs),
          sessionId: id,
          action: 'failover',
          outcome,
          by: 'warden',
          actor: 'auto',
          fromAgent: wait.from,
          agent: wait.to,
          detail,
        };
        await this.ports.ledger.write(memory, [action]);
        actions.push(action);
      };
      const finish = async (detail: string, ranOut?: ApprovedWaitsFile['ranOut'][string]): Promise<void> => {
        await this.keepWaits(current => {
          const { [id]: _over, ...rest } = current.waits;
          return {
            ...current,
            waits: rest,
            ranOut: ranOut === undefined ? current.ranOut : { ...current.ranOut, [id]: ranOut },
          };
        });
        if (ranOut !== undefined) this.lookRanOut = { ...this.lookRanOut, [id]: ranOut };
        await note(detail);
      };
      try {
        if (!live.has(id)) {
          await finish(`Its move to ${wait.to} was cancelled: the ferret is gone.`);
          continue;
        }
        const agent = await this.ports.agentOf(id);
        if (agent === undefined) {
          await finish(`Its move to ${wait.to} was cancelled: the ferret is gone.`);
          continue;
        }
        if (wait.making !== undefined) {
          // A move was started and the daemon went away before it was known to be done: look at where the ferret is, never make it again blind.
          if (agent === wait.to) {
            await this.keepWaits(current => {
              const { [id]: _over, ...rest } = current.waits;
              return { ...current, waits: rest };
            });
            await note(
              `It moved to ${wait.to} as you approved (the daemon stopped just then; nothing was repeated).`,
              'done',
            );
            moved.add(id);
          } else if (agent === wait.from && nowMs - wait.making < MAKING_GRACE_MS) {
            // Ferrets may still be taking the move up again after the restart: nothing is decided, asked or moved yet.
            waiting.add(id);
          } else
            await finish(
              agent === wait.from
                ? `It is not known whether the move to ${wait.to} was finished (the daemon stopped, or the move timed out); it is still on ${wait.from}. The Warden will not try that move again by itself. You can move it yourself: fy ferret move ${id} -a ${wait.to}`
                : `Its move to ${wait.to} was cancelled: a person moved it to ${agent}.`,
            );
          continue;
        }
        if (agent !== wait.from) {
          await finish(`Its move to ${wait.to} was cancelled: a person moved it to ${agent}.`);
          continue;
        }
        const base = wait.episode.replace(/-w\d+$/u, '');
        const before = file.ranOut[id];
        if (wait.trigger === 'login_ended') {
          // A Yes for a login that ENDED is for every ferret of it, and a ferret on a dead login can do nothing else: it waits for its jobs with no
          // 60 minutes. It ends only with the Yes of the login itself (48 hours), a No, a person's move, or the login signed in again.
          if (nowMs - wait.at >= ENDED_LOGIN_YES_MS) {
            await finish(`Your Yes to moving it to ${wait.to} is over after 48 hours. The Warden asks you again.`, {
              episode: base,
              at: nowMs,
              count: before?.episode === base ? before.count + 1 : 1,
              over: true,
            });
            continue;
          }
        } else if (nowMs - wait.at >= APPROVED_WAIT_MINUTES * 60_000) {
          const jobs = await this.ports.blockingJobs(id).catch(() => [] as readonly AgentJob[]);
          await finish(
            `Your Yes to moving it to ${wait.to} ran out after ${String(APPROVED_WAIT_MINUTES)} minutes${jobs.length === 0 ? '' : `: its background jobs still run (${jobList(jobs)})`}. The Warden asks you again.`,
            {
              episode: base,
              at: nowMs,
              count: before?.episode === base ? before.count + 1 : 1,
              ...(jobs.length === 0 ? {} : { jobs: jobList(jobs).slice(0, 240) }),
            },
          );
          continue;
        }
        const seen = await this.ports.approvals(id, wait.from, 0);
        if (seen.rejected && (instantMs(seen.approval?.rejectedAt ?? seen.approval?.at) ?? Infinity) >= wait.at) {
          await finish(`Its move to ${wait.to} was cancelled: you said No after your Yes.`);
          continue;
        }
        // A Yes for a login that ended can stand two days: a No for the SAME end given later, on the question of ANOTHER ferret, holds everybody
        // on the ordinary road and ends this one too. A No given before the Yes does not (the Yes is the later answer).
        const loginNo = memory.loginNo?.[loginYesKey(wait.from, wait.episode)];
        if (
          wait.trigger === 'login_ended' &&
          loginNo !== undefined &&
          (instantMs(loginNo.at) ?? -Infinity) >= wait.at
        ) {
          await finish(`Its move to ${wait.to} was cancelled: you said No for this login after your Yes.`);
          continue;
        }
        if (wait.trigger === 'rate_limited') {
          const here = atLimit.has(id) || subjects.some(each => each.id === id && each.agent === wait.from);
          // The reset is looked at first: a ferret that still reads "rate_limited" after it is resumed by the Warden, never moved for nothing.
          const resetPassed = wait.resetsAt !== undefined && nowMs >= wait.resetsAt;
          if (here && !resetPassed) {
            // The limit is there: whatever "worked on" was counted is over.
            if (wait.workedSince !== undefined) await this.markWorked(id, undefined);
          } else if (resetPassed || (await this.limitIsOver(id, wait, config, nowMs))) {
            // Over for certain: the reset passed, a young number under the threshold, or five minutes of work. If it comes back in the
            // same episode, the question is a NEW one (the closed ask keeps its key), without words about the 60 minutes.
            await finish(`Its move to ${wait.to} is not needed any more: its limit is over.`, {
              episode: base,
              at: nowMs,
              count: before?.episode === base ? before.count + 1 : 1,
              over: true,
            });
            continue;
          }
        }
        // From here nothing else may move it, ask about it or resume it, whatever the checks below say.
        waiting.add(id);
        // A Yes for a ferret near its limit is carried out at a quiet prompt, as the Warden's own near moves are: looked at again when its turn is over.
        // A limit that is FULL now is no near one: nothing waits for a quiet prompt then.
        if (
          wait.near === true &&
          !atLimit.has(id) &&
          fleet.find(view => view.config.id === id)?.state.turnState !== 'your-turn'
        )
          continue;
        // The Warden is switched off: nothing is moved (the time still runs, and ends the Yes above when it is over).
        if (!config.enabled || !config.autoMove.enabled) continue;
        const plan = await this.approvedPlan({
          sessionId: id,
          from: wait.from,
          to: wait.to,
          trigger: wait.trigger,
          episode: wait.episode,
        });
        if ('refused' in plan) {
          if (plan.worksAgain === true)
            await finish(`Its move to ${wait.to} is not needed any more: ${wait.from} works again (it is signed in).`);
          else if (wait.trigger === 'login_ended')
            // The login of the Yes cannot take it any more: ONE new question, never another login by itself.
            await finish(`Its move to ${wait.to} cannot go on: ${plan.refused} The Warden asks you once more.`, {
              episode: base,
              at: nowMs,
              count: before?.episode === base ? before.count + 1 : 1,
              over: true,
            });
          continue;
        }
        const result = await this.carryOut(
          plan.subject,
          config,
          observeStay(memory, id, wait.from, nowMs),
          nowMs,
          plan.target,
          wait.because,
          wait.askId,
          true,
          { episode: wait.episode, resume: wait },
        );
        if (!sameMemory(result.memory, memory)) {
          memory = result.memory;
          await this.ports.ledger.write(memory, result.action === undefined ? [] : [result.action]);
          if (result.action !== undefined) actions.push(result.action);
        }
        if (result.moved) {
          await this.keepWaits(current => {
            const { [id]: _over, ...rest } = current.waits;
            return { ...current, waits: rest };
          });
          waiting.delete(id);
          moved.add(id);
        } else if (
          result.waiting !== true &&
          result.failure?.kind === 'cannot_move' &&
          'never' in result.failure.why &&
          result.failure.why.never === true
        ) {
          waiting.delete(id);
          await finish(`Its move to ${wait.to} cannot succeed: ${result.refused ?? 'it was refused for good'}`);
        }
      } catch (error) {
        // Unknown keeps it waiting, and moves nothing: the next look tries again, and its 60 minutes end it.
        waiting.add(id);
        this.ports.journal.record('fleet.warden_approved_wait_failed', {
          sessionId: id,
          message: failureMessage(error),
        });
      }
    }
    return { memory, actions, moved, waiting };
  }

  /**
   * What an owner's Yes is carried out with: the ferret as it is now and the login it was approved to go to, judged by the same readiness
   * rules as any move (the owner named the login, so only the owner's target list does not count). A refusal is the sentence the owner reads.
   */
  private async approvedPlan(proposal: MoveProposal): Promise<
    | { readonly refused: string; readonly worksAgain?: true }
    | {
        readonly subject: AutoMoveSubject;
        readonly target: FleetRuntimeView;
        readonly trigger: AutoMoveSubject['trigger'] | undefined;
      }
  > {
    const facts = await this.ports.facts();
    const own = facts.runtimes.find(runtime => runtimeNamed(runtime, proposal.from));
    if (own === undefined) return { refused: `${proposal.from} is not a login on this machine any more` };
    if (proposal.trigger === 'login_ended') {
      const login = facts.credentials.find(credential => credential.id === own.credential.id);
      if (login !== undefined && login.ended === undefined)
        return { refused: `${proposal.from} works again (it is signed in), so nothing was moved`, worksAgain: true };
    }
    const trigger = proposal.trigger === 'verdict' ? undefined : proposal.trigger;
    const launch = await this.ports.launchOf(proposal.sessionId);
    // The owner named this login by approving it: the same readiness rules hold (a full, signed-out or gone login refuses),
    // the owner's target list and the room the Warden asks of a login it chooses itself do not.
    const ranked = rankMoveTargets({
      source: { agent: proposal.from, harness: own.harness, ...launch },
      facts,
      targets: [proposal.to],
      minHeadroomPercent: 0,
      ...(trigger === undefined ? {} : { trigger }),
    });
    const target = ranked.ready.find(runtime => runtime.wrapper === proposal.to);
    if (target === undefined)
      return {
        refused: `${proposal.to} cannot take it now. ${triedLine(ranked.tried, instantMs(facts.now ?? '') ?? undefined)}`,
      };
    // The limit's reset stands in the question's own key ("r<ms>"): a card drawn after this pick failed says when the login it left fills again.
    const reset = /^r(\d{10,})/u.exec(proposal.episode)?.[1];
    const subject: AutoMoveSubject = {
      id: proposal.sessionId,
      agent: proposal.from,
      harness: own.harness,
      ...launch,
      mode: 'auto',
      trigger: trigger ?? 'rate_limited',
      ...(reset === undefined ? {} : { resetAt: Number(reset) }),
    };
    return { subject, target, trigger };
  }

  /** The owner said No to this proposal: the lead hears it, so it does not wait for a move that will not come. */
  async declined(proposal: MoveProposal): Promise<boolean> {
    const recorded = await this.toLead(
      proposal.sessionId,
      `${proposal.from}->${proposal.to}:${proposal.episode}:declined`,
      {
        kind: 'move_rejected',
        from: proposal.from,
        to: proposal.to,
        because: await this.proposalBecause(proposal),
        why: { code: 'owner_declined' },
      },
      false,
      undefined,
      proposalKey(proposal),
      // The owner gave this No themself: with no lead it is no "could not switch logins" on their list.
      true,
    );
    return recorded !== 'unsent';
  }

  /**
   * Why the move was proposed, in the words it was raised with. A verdict-trigger proposal remembers its own words (a revive's
   * "it died 3 times in a row on X"), so an approval or a decline says the same thing and not "investigation".
   */
  private async proposalBecause(proposal: MoveProposal): Promise<string> {
    if (proposal.trigger !== 'verdict') return TRIGGER_WORDS[proposal.trigger](proposal.from);
    const memory = await this.load().catch(() => EMPTY_AUTO_MOVE_MEMORY);
    const kept = sessionMemory(memory, proposal.sessionId).proposed;
    return kept?.raiseKey === proposalKey(proposal) && kept?.because !== undefined
      ? kept.because
      : verdictWords(proposal.from);
  }

  /** Tell the ferret's lead (`lead-teller.ts`). A telling that fails never stops a move. `ownerFallback`: no lead, the owner's list. */
  private async toLead(
    sessionId: string,
    causeKey: string,
    cause: LeadCause,
    ownerFallback = false,
    ownerItem?: string,
    supersedesOwnerItem?: string,
    /** The owner is told elsewhere (the one question stands): this line is for the lead alone and never reaches the owner's list. */
    leadOnly = false,
  ): Promise<import('./lead-teller.ts').LeadOutcome | undefined> {
    return await this.ports.lead?.({
      sessionId,
      causeKey: causeKey + ':' + JSON.stringify(leadKeyDetail(cause)),
      cause,
      ...(ownerItem === undefined ? {} : { ownerItem }),
      ...(supersedesOwnerItem === undefined ? {} : { supersedesOwnerItem }),
      ...(ownerFallback ? {} : { ownerFallback: false }),
      ...(leadOnly ? { leadOnly: true as const } : {}),
    });
  }

  /**
   * The ferret waits where it is because the owner already holds a question (or said No) about its login: ONE line to its lead per
   * limit, never silence and never twice (the lead's own dedupe holds the key), and it goes on by itself at the reset as any waiting
   * ferret does. A No holds only for the limit it was given for.
   */
  private async waitsBehind(
    subject: AutoMoveSubject,
    config: WardenConfig,
    target: FleetRuntimeView,
    memory: AutoMoveMemory,
    nowMs: number,
    because: string,
    why: 'open' | 'no',
  ): Promise<Considered> {
    const until =
      subject.resetAt !== undefined && subject.resetAt > nowMs ? ` until ${dayTimeOf(subject.resetAt)}` : '';
    const reason =
      (subject.trigger === 'login_ended'
        ? `it waits where it is, ${subject.agent} needs signing in again; `
        : `it waits at the limit of ${subject.agent}${until}; `) +
      (why === 'no'
        ? `the owner said No to moving a ferret off ${subject.agent}`
        : `the owner has a question about ${subject.agent} already`);
    await this.toLead(
      subject.id,
      `${subject.id}:waits:${why}:${episodeOf(subject, nowMs)}`,
      {
        kind: 'move_rejected',
        from: subject.agent,
        to: target.wrapper,
        because,
        why: { code: 'refused', reason },
        ...resetFacts(subject, config, nowMs),
      },
      false,
      undefined,
      undefined,
      // The owner already holds the one question (or said No): a ferret that waits behind it is no second notice to them.
      true,
    );
    // The ferret's own Activity says why it stands, once per episode: a ferret without a lead has nowhere else to show it. (A ferret on an
    // ended login is parked, which its page and the login's one item already show.)
    return subject.trigger === 'login_ended'
      ? { memory, moved: false }
      : this.hold(subject, memory, nowMs, `waits-${why}`, `Waits where it is: ${reason}.`);
  }

  /** The one live authorization gate, inside the mover lock, immediately before every move. */
  private async finalGate(
    subject: AutoMoveSubject,
    to: string,
    config: WardenConfig,
    memory: AutoMoveMemory,
    askId?: string,
    /** The owner's Yes was already taken and its ask is closed: it is checked as the one answered ask, not as an open one. */
    closedYes = false,
    /** Logins was asked for the target's number just before and brought none: that is no reason to ask the person. */
    unreadOk = false,
  ): Promise<FinalGate> {
    const facts = await this.ports.facts();
    const seen = await this.ports.approvals(subject.id, subject.agent, 0);
    const cached = sessionMemory(memory, subject.id).proposed;
    if (cached?.from === subject.agent && cached.rejected && !seen.rejected)
      return { kind: 'hold', why: 'the recorded owner No could not be checked, so this approval cannot move it.' };
    if ((seen.open > 0 || seen.rejected) && seen.approval === undefined)
      return { kind: 'hold', why: 'the move approval identity could not be checked.' };
    if (askId === undefined) {
      // The Yes of THIS end passes an OLDER end's No (by the end, never by the clock); a No of this end, an open question, or a No that
      // cannot be tied to an end holds.
      const noHolds = seen.rejected && !yesOverOlderNo(memory, subject, seen.approval ?? {}, to);
      if (seen.open > 0 || noHolds)
        return {
          kind: 'hold',
          why: noHolds
            ? 'your No prevents an automatic move off this login.'
            : 'the move approval is still unanswered.',
        };
    } else {
      const exact = await this.ports.approvals(subject.id, subject.agent, 0, askId);
      const approval = exact.approval;
      const since = instantMs(sessionMemory(memory, subject.id).stay?.since) ?? 0;
      // The Yes being carried out: ONE answered ask by the owner whose key names this ferret, this login and this target; otherwise the open one.
      const yes = exact.answeredYes;
      const named = proposalOfKey(yes?.raiseKey);
      const raisedAt = closedYes ? instantMs(yes?.at) : instantMs(approval?.at);
      if (
        closedYes
          ? yes?.askId !== askId ||
            named?.sessionId !== subject.id ||
            named.from !== subject.agent ||
            (yes?.chose ?? named.to) !== to ||
            (raisedAt ?? -1) < since
          : approval?.askId !== askId || exact.open !== 1 || approval.from !== subject.agent || (raisedAt ?? -1) < since
      )
        return {
          kind: 'hold',
          why: closedYes
            ? 'that Yes does not belong to the current stay on this login, or could not be read as one answered Yes.'
            : 'that approval does not belong to the current stay on this login; it remains open.',
        };
      if (seen.rejected && (instantMs(seen.approval?.rejectedAt ?? seen.approval?.at) ?? Infinity) >= (raisedAt ?? 0))
        return { kind: 'hold', why: 'a later owner No prevents this move; the approval remains open.' };
    }
    // The live model and effort, read inside this gate: unknown, or not the one this move was weighed for, is no move.
    const keep = await this.ports.launchOf(subject.id);
    if (keep === undefined)
      return {
        kind: 'hold',
        why: 'the model it runs on could not be established, so no login can be shown to offer it.',
      };
    if (
      (subject.model !== undefined && subject.model !== keep.model) ||
      (subject.effort !== undefined && subject.effort !== keep.effort)
    )
      return {
        kind: 'hold',
        why: 'its model or effort changed since this move was weighed; the Warden will check again.',
      };
    // The owner's Yes for the whole limit ("and the other ferrets") is a person's Yes for this login: no room is asked of it either.
    const wholeYes =
      (subject.trigger === 'login_ended' || subject.trigger === 'rate_limited') &&
      memory.loginYes?.[loginYesKey(subject.agent, episodeOf(subject, instantMs(facts.now) ?? 0))]?.to === to;
    const ranked = rankMoveTargets({
      source: { ...subject, ...keep },
      facts,
      targets: [to],
      // A person's Yes to this very login is not held to the room the Warden asks of a login it chooses itself.
      minHeadroomPercent: askId !== undefined || closedYes || wholeYes ? 0 : config.autoMove.minHeadroomPercent,
      trigger: subject.trigger,
    });
    const target = ranked.ready.find(candidate => candidate.wrapper === to);
    if (target === undefined) return { kind: 'hold', why: to + ' cannot take it now. ' + triedLine(ranked.tried) };
    // An owner's Yes (an ask id, or the Yes already taken that waits for jobs) asks nothing about pages; a Warden's own move does.
    const blocked = await this.holdNow(
      subject.id,
      subject.trigger === 'login_ended',
      askId !== undefined || closedYes ? 'ignored' : 'with-owner',
    );
    if (blocked !== undefined) return { kind: 'hold', why: blocked, owner: true };
    // The move port also compares this source under Ferrets' serial lock: a manual move after this read must fail.
    if ((await this.ports.agentOf(subject.id)) !== subject.agent)
      return { kind: 'hold', why: 'it is no longer on the validated source login.' };
    // Near its limit the target is judged again on the near rule (still fresh within 90 s, still under the line, still roomier).
    if (subject.near !== undefined && nearTargets([target], facts, subject, config, new Set()).length === 0)
      return { kind: 'hold', why: `${to} no longer has room.` };
    const allowed = allowedMove(facts, subject.agent, target);
    const reading = subject.near === undefined ? noFreshReading(target, facts) : undefined;
    // The owner's Yes to the ONE question for this ended login (answered for a ferret of the same end, onto this very target) is the approval.
    const yes = wholeYes && target.wrapper === to;
    if (askId === undefined && !yes && (allowed === undefined || (reading !== undefined && !unreadOk))) {
      const why = offWhy(facts, subject.agent, target) ?? askedWhy(facts, subject.agent, target);
      return {
        kind: 'propose',
        target,
        ...(reading === undefined ? {} : { reading }),
        ...(why === undefined ? {} : { why }),
      };
    }
    return { kind: 'move', target, keep, ...(askId !== undefined || allowed === undefined ? {} : { allowed }) };
  }

  /**
   * The part of an APPROVED move (or one between two logins the owner marked allowed) that touches the ferret: its background jobs, the last look at the owner's hold, the move,
   * the ledger. A job the Warden may not stop is the reason the move is refused: the owner reads it in the answer.
   */
  private async carryOut(
    subject: AutoMoveSubject,
    config: WardenConfig,
    incoming: AutoMoveMemory,
    nowMs: number,
    target: FleetRuntimeView,
    because: string,
    askId?: string,
    approved = false,
    /** An owner's Yes: the proposal's episode, and (when it is carried on from its wait) the wait itself. */
    yes?: { readonly episode: string; readonly near?: boolean; readonly resume?: ApprovedWait },
    /** The target's number was asked for just before and could not be had: the login counts as usable until it says it is full. */
    unreadOk = false,
  ): Promise<Considered> {
    // A Yes carried on from its wait has no open question left: a hold it meets says the move goes by itself.
    const byItself = yes?.resume !== undefined;
    const words = (reason: string): string => ownerWords(approved, because, reason, byItself);
    // The wait for its jobs may clear its mark (the jobs ended), so what follows works on this copy.
    let memory = incoming;
    // A pause that names a login (the Warden's rotation, or an approved move that was refused) holds that login alone.
    // A pause that names none (the ferret itself was the trouble) holds every Warden move, never an owner's Yes to a login
    // the pause does not name.
    const paused = sessionMemory(memory, subject.id).retry?.to;
    if (retryPending(memory, subject, nowMs, approved) && (paused === undefined ? true : paused === target.wrapper))
      return { memory, moved: false, refused: 'The move will be checked again after the normal sweep pause.' };
    // The approval path owns its one report. Carry structured refusals back instead of sending a second one here.
    const heldCause = async (reason: string, detail: string, cause: LeadCause, owner: boolean): Promise<Considered> => {
      if (!approved)
        return owner
          ? await this.holdAndTell(subject, memory, nowMs, reason, detail, cause)
          : await this.holdAndLead(subject, memory, nowMs, reason, detail, cause);
      return { ...this.hold(subject, memory, nowMs, reason, detail), failure: cause };
    };
    /** The hold and the live gate, read now: the answer to give when the move is not to be made, or the gate that lets it through. */
    const decide = async (): Promise<
      { readonly answer: Considered } | { readonly gate: Exclude<FinalGate, { readonly kind: 'hold' | 'propose' }> }
    > => {
      const late = await this.holdNow(
        subject.id,
        subject.trigger === 'login_ended',
        approved ? 'ignored' : 'with-owner',
      );
      if (late !== undefined) return { answer: this.hold(subject, memory, nowMs, 'owner', words(late)) };
      const gate = await this.finalGate(
        subject,
        target.wrapper,
        config,
        memory,
        askId,
        yes?.resume !== undefined,
        unreadOk,
      ).catch(error => ({
        kind: 'hold' as const,
        why: `the live move checks could not be read (${failureMessage(error)}). The Warden will check again.`,
      }));
      if (gate.kind === 'hold') {
        // Near its limit nothing is cut: a gate that no longer holds is a quiet wait for the next look.
        if (subject.near !== undefined) return { answer: { memory, moved: false } };
        const ownerGate = approved && 'owner' in gate && gate.owner === true;
        const detail = ownerGate ? notMovedYet(gate.why, byItself) : `Not moved: ${gate.why}`;
        // The approval path owns its one report (it carries `refused` back); a scheduled move tells the lead here.
        if (approved) return { answer: this.hold(subject, memory, nowMs, 'move_gate', detail) };
        return {
          answer: await this.holdAndLead(subject, memory, nowMs, 'move_gate', detail, {
            kind: 'move_rejected',
            from: subject.agent,
            to: target.wrapper,
            because,
            why: { code: 'refused', reason: gate.why },
            ...resetFacts(subject, config, nowMs),
          }),
        };
      }
      if (gate.kind === 'propose') {
        if (subject.working === true || (subject.near !== undefined && nearAsked(memory, subject)))
          return { answer: { memory, moved: false } };
        return {
          answer: await this.propose(subject, config, gate.target, memory, nowMs, because, gate.reading, gate.why),
        };
      }
      return { gate };
    };
    // The job read is ADVISORY: it only names jobs it can positively see. When it cannot answer (the port is absent, the read
    // throws) the diagnostic is kept in the journal and the move goes on to Ferrets' own UNFORCED safety check, which stays the
    // final authority — no owner notice, no hold, no failure record is made of a read that did not happen.
    let jobs: readonly AgentJob[] = [];
    try {
      jobs = await this.ports.blockingJobs(subject.id);
    } catch (error) {
      this.ports.journal.record('fleet.warden_auto_move_jobs_unread', {
        sessionId: subject.id,
        reason: `its background jobs could not be read (${failureMessage(error)}); the move's own check decides`,
      });
    }
    // Before the limit nothing is cut and nothing is stopped: a ferret with a job running waits, and says nothing.
    if (jobs.length > 0 && subject.near !== undefined && !approved) return { memory, moved: false };
    // Its wait for the jobs (`autoMove.waitMinutes`) is marked on its ledger entry as `asked`: the Warden is not asking the
    // ferret anything (a ferret at its limit or off its login cannot answer), it gives the jobs time to end by themselves.
    const waiting = sessionMemory(memory, subject.id).asked;
    const waitStarted = waiting?.from === subject.agent ? instantMs(waiting.at) : undefined;
    // A job that ended by itself ends the wait: the move goes on at once, and a later job starts a wait of its own. While the ferret WORKS
    // (a message is tried on the full login), no job named is no job ended: the list holds only what is surely seen, and a try that is then
    // refused would leave the wait to begin anew. One near its limit only may have begun to work since it was looked at: under a
    // limit whose reset is known `settle` ends its wait.
    const mayWork = subject.working === true || (subject.near !== undefined && waiting?.reset !== undefined);
    if (jobs.length === 0 && waiting !== undefined && !mayWork)
      memory = withSession(memory, subject.id, ({ asked: _ended, ...entry }) => entry);
    const stopping = jobs.length > 0 && !approved ? await this.jobsStopped(config) : { from: undefined, never: '' };
    if (jobs.length > 0 && !approved) {
      const waitMs = config.autoMove.waitMinutes * 60_000;
      if (waitStarted === undefined) {
        this.ports.journal.record('fleet.warden_auto_move_jobs_waiting', {
          sessionId: subject.id,
          minutes: config.autoMove.waitMinutes,
        });
        const detail = `Not moved yet although ${because}: its background jobs are running (${jobList(jobs)}). The Warden waits up to ${config.autoMove.waitMinutes} minutes for them to end by themselves, and moves it at once if they do.${stopping.from !== undefined && nowMs + waitMs >= stopping.from ? ' If they do not, it stops them and moves it.' : ''}`;
        return {
          moved: false,
          refused: detail,
          memory: withSession(memory, subject.id, entry => ({
            ...entry,
            asked: {
              at: isoFromMs(nowMs),
              trigger: subject.trigger,
              from: subject.agent,
              ...(subject.resetAt === undefined ? {} : { reset: subject.resetAt }),
            },
          })),
          action: {
            at: isoFromMs(nowMs),
            sessionId: subject.id,
            action: 'failover',
            outcome: 'held',
            by: 'warden',
            actor: 'auto',
            fromAgent: subject.agent,
            detail,
          },
        };
      }
      // Still inside the wait: nothing to say, nothing to do; the next sweep looks again.
      if (nowMs < waitStarted + waitMs) return { memory, moved: false };
    }
    if (jobs.length > 0) {
      // The wait ran out (an approval never waits): the hold says how long the Warden gave them.
      const waitedMinutes = waitStarted === undefined || approved ? undefined : config.autoMove.waitMinutes;
      // A wiring that cannot stop jobs, and an owner who was not told yet that they are stopped, count exactly as one who does not allow it.
      // Nor does a Yes of the owner's stop one: it was given to a move, not to the end of a job, and it waits (60 minutes).
      if (approved || stopping.from === undefined || nowMs < stopping.from) {
        // The owner's Yes is not thrown away: it waits for the jobs, for a fixed time counted from the click.
        if (approved && yes !== undefined && askId !== undefined && this.ports.waits !== undefined)
          return await this.holdYesForJobs(subject, memory, nowMs, target, because, askId, jobs, yes);
        return await heldCause(
          'jobs',
          `Not moved although ${because}: its background jobs are still running (${jobList(jobs)})${waitedMinutes === undefined ? '' : ` after waiting ${waitedMinutes} minutes for them to end`}. ${approved ? 'A move you approve stops no job.' : stopping.from === undefined ? stopping.never : `The Warden stops such jobs from ${pacificOf(stopping.from)} on.`} ${approved ? 'Approve it again once they have ended.' : 'The Warden will check again.'}`,
          {
            kind: 'move_rejected',
            from: subject.agent,
            to: target.wrapper,
            because,
            why: {
              code: 'jobs',
              jobs: jobList(jobs),
              ...(approved ? { approved: true as const } : {}),
              ...(waitedMinutes === undefined ? {} : { waitedMinutes }),
            },
            ...resetFacts(subject, config, nowMs),
          },
          false,
        );
      }
      // EVERY CHECK OF THE MOVE FIRST, so no job ends for a move that is then not made: the hold, the logins, the caps, the marks.
      const before = await decide();
      if ('answer' in before) return before.answer;
      // A move that would be refused whatever runs in the pane (its conversation cannot go to the other login) ends no job: the move below is
      // refused in its own words, with nothing touched. A question that breaks stops none either: the move, never forced, decides.
      const { target: onto, keep } = before.gate;
      const refusedAnyway = await (
        this.ports.moveRefusal?.(subject.id, onto.wrapper, keep) ?? Promise.resolve(undefined)
      ).then(
        sentence => sentence !== undefined,
        () => true,
      );
      if (!refusedAnyway) {
        // Asked once more by Ferrets when it knows the jobs, right before the first signal: nothing is stopped under a card opened since.
        const opened: { hold?: string | undefined } = {};
        const result = await this.ports
          .stopJobs(subject.id, async () => {
            opened.hold = await this.holdNow(subject.id, subject.trigger === 'login_ended', 'with-owner');
            return opened.hold === undefined;
          })
          .catch((error: unknown) => ({ refused: failureMessage(error) }));
        if (opened.hold !== undefined) return this.hold(subject, memory, nowMs, 'owner', words(opened.hold));
        if ('refused' in result)
          return await heldCause(
            'jobs',
            `Not moved although ${because}: its background jobs are still running (${jobList(jobs)}) and could not be stopped: ${result.refused}. The Warden will check again.`,
            {
              kind: 'move_rejected',
              from: subject.agent,
              to: target.wrapper,
              because,
              why: { code: 'jobs', jobs: jobList(jobs), ...(waitedMinutes === undefined ? {} : { waitedMinutes }) },
              ...resetFacts(subject, config, nowMs),
            },
            false,
          );
        // Written down before anything else can fail: from here on the ferret is owed the words that name them.
        memory = withStoppedJobs(memory, subject.id, await this.maskedJobs(result.stopped));
        await this.ports.ledger.write(memory);
        await this.ports.emit(subject.id, 'warden.auto_move_stopped_jobs', {
          stopped: jobFacts(result.stopped),
          survivors: jobFacts(result.survivors),
        });
        this.ports.journal.record('fleet.warden_auto_move_stopped_jobs', {
          sessionId: subject.id,
          stopped: result.stopped.map(job => job.pid),
          survivors: result.survivors.map(job => job.pid),
        });
        if (result.survivors.length > 0)
          return await heldCause(
            'survivors',
            `Not moved although ${because}: these background jobs were still running after the Warden stopped them: ${jobList(result.survivors)}.`,
            {
              kind: 'move_rejected',
              from: subject.agent,
              to: target.wrapper,
              because,
              why: { code: 'survivors', jobs: jobList(result.survivors) },
              ...resetFacts(subject, config, nowMs),
            },
            true,
          );
      }
    }

    // Everything above awaited (facts, jobs, stopping them): read the hold and the gate once more, immediately before the move.
    const decided = await decide();
    if ('answer' in decided) return decided.answer;
    const { gate } = decided;
    target = gate.target;
    const allowed = gate.allowed;

    // Every job stopped for it and not told yet, those of an earlier try that was refused too. A move before the limit sends no words,
    // so it leaves them written down for the next ones.
    const owed = sessionMemory(memory, subject.id).stoppedJobs ?? [];
    const stopped = subject.near === undefined ? owed : [];
    const note = moveNote(subject.agent, target.wrapper, because, stopped);
    const base = {
      at: isoFromMs(nowMs),
      sessionId: subject.id,
      action: 'failover' as const,
      by: 'warden' as const,
      actor: 'auto' as const,
      agent: target.wrapper,
      fromAgent: subject.agent,
    };
    // THE MOVE IS COUNTED BEFORE IT IS MADE (the hourly cap): a program that dies between the move and the ledger write would otherwise
    // lose the count, and one move an hour could become two. A move that cleanly did not happen takes its count out again below.
    // A Yes carried on from its wait writes its mark FIRST: found after a crash it is looked at, never made again blind.
    if (yes?.resume !== undefined) await this.markMaking(subject.id, nowMs);
    const counting = withMove(memory, subject.id, nowMs);
    await this.ports.ledger.write(counting);
    try {
      // NEVER FORCED, force-stop or not. Stopping its jobs is all the owner allowed; the move's own safety
      // check then reads the pane afresh, and anything else in the way — work it cannot see, a blocker that is not
      // one of the ferret's jobs, a job that came back — still keeps the ferret where it is.
      // A resting ferret moved before the cut gets no note: its turn is over, and a first message would start one nobody asked for. Whether
      // it was over is read once more when the pane is gone: the cut can fall between the look and the move.
      await this.ports.move(subject.id, {
        agent: target.wrapper,
        from: subject.agent,
        ...(subject.near === undefined ? { note } : {}),
        ...(subject.working === true
          ? { note: workingMoveNote(subject.agent, target.wrapper, because), atBreak: true as const }
          : subject.near === undefined
            ? {}
            : { noteIfCut: wordsIfCut(subject, target.wrapper, because, nowMs) }),
        keep: gate.keep,
      });
    } catch (error) {
      // A DEFINITE refusal takes exactly this one count out of the ledger as it stands NOW (never a copy from before the move); a time-out
      // or any other end is not known to be clean, so the count stays (a move counted that was not made costs an hour; two moves cost more).
      // WHERE THE FERRET STANDS says whether the move landed, whatever the error is called: the port answers a refusal ("the ferret was relaunched, but
      // its new turn could not be typed") also for a move that DID happen. Read before anything is taken back.
      const standsOn = await this.ports.agentOf(subject.id).catch(() => undefined);
      // Where it stands could not be read after the pane was let go: that is "not known", never "did not land", so the login is left alone as if it had.
      // A TYPED refusal from BEFORE the pane was let go is never a landing, wherever the ferret stands (a person may have moved it
      // there); for every other error where it stands decides.
      const landedNow =
        error instanceof MovePreflightRefusal && !error.paneLetGo
          ? false
          : standsOn === undefined
            ? error instanceof MovePreflightRefusal
            : standsOn === target.wrapper;
      if (yes?.resume !== undefined && nothingMoved(error) && !landedNow) await this.markMaking(subject.id, undefined);
      const own = nothingMoved(error) && !landedNow ? withoutMove(counting, subject.id, isoFromMs(nowMs)) : counting;
      const start = ownEntryOn(await this.load(), own, subject.id);
      // The callers write only an answer that differs from what they held before the move, so the ledger is written here, once.
      await this.ports.ledger.write(start);
      // The internet was down at the call: nothing moved and nothing failed, so nothing is held, listed, told or counted.
      if (error instanceof OfflineRefusedError) return { memory: start, moved: false };
      // It had begun its next step: nothing was touched and nothing failed. Its next break is tried.
      if (error instanceof BreakPassedError) return { memory: start, moved: false, breakPassed: true };
      // Before the limit a ferret nothing touched is fine where it is: told to nobody. At the limit its rule speaks.
      if (subject.near !== undefined && !approved && refusedUntouched(error)) {
        const reason = await (this.ports.mask ?? (async (text: string) => text))(failureMessage(error)).catch(
          () => undefined,
        );
        this.ports.journal.record('fleet.warden_near_move_refused', {
          sessionId: subject.id,
          from: subject.agent,
          to: target.wrapper,
          code: error.refusal.code,
          ...(reason === undefined ? {} : { reason }),
        });
        return { memory: nearRetryLater(start, subject, nowMs, config, error), moved: false };
      }
      const notNow =
        approved || subject.near !== undefined ? undefined : refusedAtWork(start, incoming, subject, nowMs, error);
      if (notNow !== undefined) {
        this.ports.journal.record('fleet.warden_move_not_now', {
          sessionId: subject.id,
          from: subject.agent,
          to: target.wrapper,
        });
        return { memory: notNow, moved: false };
      }
      // The move LANDED and then failed (the claude ended at its start, its turn could not be typed): the ferret stands on the new login, and a
      // dead ferret is no place to leave it. The card with the logins is drawn from where it stands now, and nothing moves it meanwhile.
      const landedOn = standsOn;
      if (landedNow && landedOn !== undefined && approved) {
        const reason = failureMessage(error);
        const others = Math.max(
          0,
          (this.lookAtLimit.get(subject.agent) ?? this.lastAtLimit.get(subject.agent) ?? 1) - 1,
        );
        const short = clipAtWord(reason, 160);
        // ONLY a program that PROVED ended at its start strikes the login off for every ferret (a slow start or a turn that could not be typed strikes nothing off).
        const struckHere = error instanceof MovePreflightRefusal && error.refusal.code === 'ended_at_start';
        // Written down WITH the hold: a miss (the facts did not answer, Ferretry started again) is tried again at the next look.
        const marked = withSession(start, subject.id, entry => ({
          ...entry,
          held: autoMoveHoldKey(subject, 'failed'),
          landed: {
            on: landedOn,
            reason: short,
            because,
            at: isoFromMs(nowMs),
            tries: 0,
            others,
            ...(askId === undefined ? {} : { oldAskId: askId }),
            ...(struckHere ? { struck: true as const } : {}),
            subject: {
              id: subject.id,
              agent: subject.agent,
              harness: subject.harness,
              ...(subject.model === undefined ? {} : { model: subject.model }),
              ...(subject.effort === undefined ? {} : { effort: subject.effort }),
              mode: subject.mode,
              ...(subject.name === undefined ? {} : { name: subject.name }),
              trigger: subject.trigger,
              ...(subject.resetAt === undefined ? {} : { resetAt: subject.resetAt }),
            },
          },
        }));
        // The login the owner's pick failed on is marked "just failed" for every ferret's card and is left out of the Warden's own moves for an hour, keyed by the
        // login's credential as everywhere else (the wrapper is only what the card names). Its ONE item for the owner is raised only when its program proved ended.
        // A program that LIVES (it was only not handed its turn) strikes nothing off, as on every other road: the words say what is true and a word to it lets it go on.
        const held = struckHere ? withLoginFailed(marked, target.credential.id, short, nowMs) : marked;
        this.afterLanded(subject.id, config, nowMs);
        // The owner's ONE item for the login: it names the ferret and counts the others that wait on it (one that is there already is only added).
        if (struckHere) await this.nameStruck(target, subject, nowMs).catch(() => undefined);
        const landed = `Tried to move it from ${subject.agent} to ${target.wrapper} because ${because}, and the move did not take: ${reason}. It stands on ${landedOn} now; the Warden asks you where it goes.`;
        return {
          memory: held,
          action: { ...base, outcome: 'failed', detail: landed },
          moved: false,
          drew: true,
          failure: {
            kind: 'cannot_move',
            from: subject.agent,
            because,
            why: {
              code: 'move_refused',
              to: target.wrapper,
              reason,
              // The lead reads what is true of the ferret: moved there and not handed its turn, or ended at its start there.
              landed: struckHere ? ('ended' as const) : ('unfed' as const),
            },
            ...resetFacts(subject, config, nowMs),
          },
        };
      }
      // The owner approved ONE login, so their move is never taken to another. The Warden's own move tries the next one.
      // A move that LANDED and failed is no "try the next login": the ferret stands dead on the new login, and it is told to the owner.
      const rotate = !approved && !landedNow && anotherLoginMayTakeIt(error);
      let next = rotate
        ? failedOnto(start, subject, target, nowMs, config)
        : retryableMoveRefusal(error)
          ? retryLater(start, subject, nowMs, config, approved ? target.wrapper : undefined)
          : withSession(start, subject.id, entry => ({ ...entry, held: autoMoveHoldKey(subject, 'failed') }));
      // That login is no target of the Warden's own moves for an hour, for every ferret (a person may still pick it) — but ONLY when
      // the ferret's program ENDED there. The move's refusal is the same for a start that is only slow, a turn not handed over and
      // typing on hold: a ferret that lives there strikes nothing off, and nothing is said of it.
      // ONLY a program that PROVED ended at its start (the move's own code for it) strikes a login off: a slow start, a turn that
      // could not be typed into a live pane, typing on hold and anything not known are all other codes and strike nothing off.
      const ended = error instanceof MovePreflightRefusal && error.refusal.code === 'ended_at_start';
      const struck = landedNow && ended;
      if (struck) next = withLoginFailed(next, target.credential.id, clipAtWord(failureMessage(error), 160), nowMs);
      if (landedNow && !struck)
        this.ports.journal.record('fleet.warden_move_landed_alive', {
          sessionId: subject.id,
          from: subject.agent,
          to: target.wrapper,
          code: error instanceof MovePreflightRefusal ? error.refusal.code : 'error',
        });
      // Unknown (the logins could not be read) is not "none left": it says nothing and the next sweep rotates on.
      const another = rotate
        ? await this.hasUntried(subject, config, failedTargets(next, subject), next, nowMs)
        : false;
      // Refused for good (the conversation cannot be resumed on another login): the harness's own sentence, whole, is the reason.
      const never = moveNeverSucceeds(error);
      const detail = struck
        ? `${target.wrapper} gave no sign of life at its start: the ferret was moved there from ${subject.agent}${standsOn === undefined ? '' : ` and stands on ${standsOn} now`}. The Warden sends no ferret to ${target.wrapper} for an hour. (${failureMessage(error)})`
        : landedNow
          ? `${subject.id} was moved to ${target.wrapper} and was not handed its turn (${failureMessage(error)}). A word to it lets it go on.`
          : never
            ? failureMessage(error)
            : `Tried to move it from ${subject.agent} to ${target.wrapper} because ${because}, and the move did not take: ${failureMessage(error)}.${another === false ? '' : ' The Warden will try another login.'}`;
      // The owner, and the lead, hear of it only when no other login is left to try: once an episode.
      const exhausted = another === false;
      const failure: LeadCause = {
        kind: 'cannot_move',
        from: subject.agent,
        because,
        why: {
          code: 'move_refused',
          to: target.wrapper,
          reason: failureMessage(error),
          ...(never ? { never: true as const } : {}),
          ...(landedNow ? { landed: struck ? ('ended' as const) : ('unfed' as const) } : {}),
        },
        ...resetFacts(subject, config, nowMs),
      };
      // A rotating move's end is the episode's ONE report (either path, any target, across a restart). Any other failure
      // (an owner-approved move, a refusal about the request) keeps its own telling: the pause makes it one.
      if (rotate && exhausted)
        next = await this.reportExhausted(subject, next, nowMs, config, `Moving ${subject.id} failed`, detail, failure);
      else if (!rotate) {
        // A move that LANDED is told to the LEAD first: a ferret that has one is not also on the owner's list (the lead hears it, and the
        // login's own item tells the owner of a login that does not start). Only a ferret nobody leads is listed.
        const leadKey = `${autoMoveHoldKey(subject, 'failed')}>${target.wrapper}:${episodeOf(subject, nowMs)}`;
        const leadFirst =
          landedNow && !approved ? await this.toLead(subject.id, leadKey, failure).catch(() => undefined) : undefined;
        const ledByLead = leadFirst === 'lead' || leadFirst === 'pending' || leadFirst === 'already';
        // A login the Warden has just struck off is the owner's ONE line, whether another login can take the ferret or not, and whoever asked for
        // the move (an owner's Yes too): the item names the ferret and counts the others that wait. A line of the ferret beside it, standing ten
        // seconds and ringing a phone, is one too many; but where the item does not stand (a question hides it, or it could not be raised) the
        // failed move keeps its own line, so that an owner's Yes never ends in silence.
        const itemSaysIt = struck && (await this.nameStruck(target, subject, nowMs));
        if (!ledByLead && !itemSaysIt)
          await this.tell(subject, `Moving ${subject.id} failed`, detail, undefined, {
            kind: 'failed',
            ...(landedNow ? { landed: true as const } : {}),
            ...(never ? { never: true as const } : {}),
            ...(never && subject.resetAt !== undefined && subject.resetAt > nowMs
              ? { resetAtMs: subject.resetAt }
              : {}),
          });
        if (!approved && !landedNow) await this.toLead(subject.id, leadKey, failure);
      }
      return { memory: next, action: { ...base, outcome: 'failed', detail }, moved: false, failure };
    }
    const detail =
      `Moved it from ${subject.agent} to ${target.wrapper} because ${because}.` +
      (stopped.length === 0 ? '' : ` Stopped its background jobs first: ${jobList(stopped)}.`) +
      (allowed === undefined ? '' : ` Logins ${allowed.from} and ${allowed.to} are both allowed for automatic moves.`);
    const logins = allowed === undefined ? {} : { fromLogin: allowed.from, toLogin: allowed.to, bothAllowed: true };
    await this.ports.emit(subject.id, 'warden.auto_moved', {
      from: subject.agent,
      to: target.wrapper,
      trigger: subject.trigger,
      ...logins,
      ...(stopped.length === 0 ? {} : { stopped: jobFacts(stopped) }),
    });
    this.ports.journal.record('fleet.warden_auto_moved', {
      sessionId: subject.id,
      from: subject.agent,
      to: target.wrapper,
      trigger: subject.trigger,
      ...logins,
    });
    const counted = withSession(recordMove(memory, subject.id, nowMs), subject.id, entry => ({
      ...entry,
      stay: sessionMemory(memory, subject.id).stay,
      ...(subject.near === undefined || owed.length === 0 ? {} : { stoppedJobs: owed }),
    }));
    const moved = withoutLoginFailed(observeStay(counted, subject.id, target.wrapper, nowMs), target.credential.id);
    // A ferret cut at its limit that the Warden has now moved on is no stop any more: its line leaves the owner's item at once.
    await settleLimitStopOf(this.ports.stops, memory, subject.id);
    // A ferret that waited on a login that did not start has gone on, by whichever road (its own look, the owner's Yes, a rotation).
    if (this.waitingOnStruck.size > 0) await this.wentOnFromStruck(subject);
    // A move there worked: the login is no longer left alone, and the owner's item for it closes.
    if (loginFailedNow(memory, target.credential.id, nowMs)) {
      this.waitingOnStruck.delete(target.credential.id);
      await this.ports.loginBroken
        ?.clear(target.credential.id, `A move to ${target.wrapper} worked.`)
        .catch(() => undefined);
    }
    // Its lead may wait for what one of those jobs would have made. It alone hears it: the owner has the row under Recent actions.
    if (stopped.length > 0)
      await this.toLead(
        subject.id,
        `${subject.id}:moved:${isoFromMs(nowMs)}`,
        { kind: 'moved', from: subject.agent, to: target.wrapper, because, jobs: jobList(stopped) },
        false,
        undefined,
        undefined,
        true,
      ).catch(() => undefined);
    return { memory: moved, action: { ...base, outcome: 'done', detail }, moved: true };
  }

  /**
   * No login can take the ferret, and this is the ONE place that says so, whichever path found it: the carry-out's
   * catch, a sweep that finds nothing left to try, an ended login with no target. Per episode (the key the ledger holds,
   * never one computed now) it does three things, on every sweep that finds the episode exhausted, remembering none of them:
   *   (a) the owner's notice — except for `login_ended`, whose end is ONE Logins item for the whole login — as ONE keyed raise
   *       (the episode's key: the raise is once per key even after the owner dismissed it, and a refusal is simply
   *       asked again next sweep);
   *   (b) the list of ferrets the Warden could not move (one line per ferret: the same list again is no change);
   *   (c) the lead's report, for the lead ALONE (the owner has (a), or Logins' item). It is handed over on EVERY sweep that
   *       finds the episode exhausted, under the episode's one key, and the lead-teller's own per-key dedupe makes that one
   *       report: nothing here marks it delivered, because 'pending' and 'already' do not mean it was (a report the outbox
   *       gave up on after its six tries answers 'already' until its receipt expires). DECLARED GAP: such a given-up
   *       report is re-sent only once the lead-teller's receipt for it expires (a day) and it requeues; a new reset or a
   *       new sign-in is a new key.
   * The episode's record is written BEFORE any of them, so a restart finds the same key and the raises are the same ones.
   */
  private async reportExhausted(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    config: WardenConfig,
    title: string,
    detail: string,
    cause: LeadCause,
    tried: readonly MoveTargetTried[] = [],
    /** The ladder already has this ferret as a stop (an ended login's own): no line to the lead besides. */
    stopReported = false,
    /**
     * The login's own item tells the owner: no stop and no notice of the ferret's own, the lead alone hears, once for THIS key (the
     * strike of the login, which the ledger keeps: an episode of the ferret is taken away at every sweep for a ferret that is no subject).
     */
    leadKey?: string,
  ): Promise<AutoMoveMemory> {
    const ownerQuiet = leadKey !== undefined;
    let next = memory;
    // The episode is saved when first found exhausted (its key is fixed by that write; its reset time is learned by
    // `learnReset` before any guard): `recordEpisode` leaves everything else as it was.
    const known = recordEpisode(next, subject, nowMs);
    if (!hasEpisode(next, subject) || !sameMemory(known, next)) {
      next = known;
      await this.ports.ledger.write(next);
    }
    const episode = episodeKeyOf(next, subject);
    if (episode === undefined) return next;
    // A ferret CUT at its limit that no login can take is one open stop of the ladder (lead, the next above, the ferret the owner
    // drives, then one item), reported FIRST: when the ladder has it, the owner is told nothing of their own here — the ladder
    // raises its one item when nobody took it. Without the ladder, or when its report fails, everything is told the old way.
    // What the Warden does at the reset is read where it is decided (`limitFacts`: automatic, resuming allowed, nobody holds it).
    const stop =
      !ownerQuiet && cause.kind === 'cannot_move' && cause.why.code === 'no_login' && subject.trigger !== 'login_ended'
        ? await reportLimitStop(
            this.ports.stops,
            {
              ferret: { id: subject.id, ...(subject.name === undefined ? {} : { name: subject.name }) },
              login: subject.agent,
              reason: subject.trigger === 'budget_exceeded' ? 'spend' : 'usage',
              tried,
              episode,
              nowMs,
              ...(await this.limitFacts(subject, config, cause).then(({ resetAtMs, resumesItself }) => ({
                ...(resetAtMs !== undefined && resetAtMs > nowMs ? { resetAt: resetAtMs } : {}),
                ...(resumesItself === true ? { resumesItself } : {}),
              }))),
            },
            this.ports.mask,
          )
        : undefined;
    // Listed on the one machine notice: as one whose move failed when a move really did, else as one that waits for a login.
    // A ferret on an ended login is listed only when a move failed (its end is ONE Logins item).
    const failedMove = failedTargets(next, subject).length > 0;
    // The ladder has the stop: the list's own line of the same ferret (listed while moves were switched off) is said by the stop now.
    if (stop === 'reported' && !failedMove) await this.ports.unlist?.(subject.id).catch(() => undefined);
    if (ownerQuiet) {
      // Nothing of the ferret's own for the owner.
    } else if (subject.trigger !== 'login_ended') {
      if (stop !== 'reported' || failedMove)
        await this.tell(
          subject,
          title,
          detail,
          `exhausted|${episode}`,
          failedMove ? { kind: 'failed', episode } : { ...(await this.limitFacts(subject, config, cause)), episode },
        );
    } else if (failedMove) await this.listFailed(subject.id, detail);
    if (stop === 'reported' || stopReported) return next;
    if (this.ports.lead === undefined) return next;
    await this.ports
      .lead({
        sessionId: subject.id,
        causeKey: leadKey ?? `exhausted|${episode}`,
        cause,
        ownerFallback: false,
        leadOnly: true,
      })
      .catch(() => undefined);
    return next;
  }

  /** No login can take it: recorded once, then the episode's one report ({@link reportExhausted}). */
  private async holdNoTarget(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    detail: string,
    cause: LeadCause,
    config: WardenConfig,
    tried: readonly MoveTargetTried[] = [],
    /** The owner is told by the login's own item: only the lead hears of it, once for this key. */
    leadKey?: string,
  ): Promise<Considered> {
    const held = this.hold(subject, memory, nowMs, 'no_target', detail);
    const next = await this.reportExhausted(
      subject,
      held.memory,
      nowMs,
      config,
      `${subject.id} could not be moved`,
      detail,
      cause,
      tried,
      false,
      leadKey,
    );
    return { ...held, memory: next };
  }

  /** Whether a ready login has not yet failed this ferret; `undefined` when the facts cannot be read (unknown, not "none"). */
  private async hasUntried(
    subject: AutoMoveSubject,
    config: WardenConfig,
    failed: readonly string[],
    memory: AutoMoveMemory,
    nowMs: number,
  ): Promise<boolean | undefined> {
    const facts = await this.ports.facts().catch(() => undefined);
    if (facts === undefined) return undefined;
    const { ready } = rankMoveTargets({
      source: subject,
      facts,
      targets: config.autoMove.targets,
      minHeadroomPercent: config.autoMove.minHeadroomPercent,
      ...(subject.trigger === 'login_ended' ? { trigger: subject.trigger } : {}),
    });
    return ready.some(runtime => !hasFailed(failed, runtime) && !loginFailedNow(memory, runtime.credential.id, nowMs));
  }

  /**
   * The login a ferret on an ENDED login goes to: every login of its harness and provider that is ready and not
   * about to end (and the refusals every move has), the one a crashed `intent` named when it still
   * qualifies, else the one the spread gives it. None: the ferret is PARKED where it is — no login to
   * take it — and the action is recorded once (the owner's one item per login is Logins').
   */
  private async chooseEnded(
    subject: AutoMoveSubject,
    config: WardenConfig,
    memory: AutoMoveMemory,
    nowMs: number,
    wave: Wave,
    key: string,
    because: string,
  ): Promise<Considered | { readonly target: FleetRuntimeView }> {
    const settings = config.autoMove;
    const choice = rankMoveTargets({
      source: subject,
      facts: wave.facts,
      targets: settings.targets,
      minHeadroomPercent: settings.minHeadroomPercent,
      trigger: 'login_ended',
    });
    const recorded = memory.ends?.[key];
    const redo =
      recorded?.phase === 'intent' ? choice.ready.find(runtime => runtime.wrapper === recorded.to) : undefined;
    const failed = failedTargets(memory, subject);
    const available = withoutTerminal(choice.ready, wave.facts);
    const struckOff = (runtime: FleetRuntimeView): boolean => loginFailedNow(memory, runtime.credential.id, nowMs);
    const untried = available.filter(runtime => !hasFailed(failed, runtime) && !struckOff(runtime));
    // As at a limit: a marked target with a fresh number first, so a login whose read fails never takes the ferret's place in the spread.
    const usable = usableNow(untried, wave.facts, subject.agent);
    const yesTo = memory.loginYes?.[loginYesKey(subject.agent, episodeOf(subject, nowMs))]?.to;
    const yesTarget = untried.find(runtime => runtime.wrapper === yesTo);
    const target =
      redo ??
      yesTarget ??
      (usable.length > 0
        ? pickSpread(usable, wave.facts, wave.placed)
        : untried.length > 0
          ? pickSpread(untried, wave.facts, wave.placed)
          : untriedFirst(
              available.filter(runtime => !struckOff(runtime)),
              failed,
            )[0]);
    if (target !== undefined) return { target };
    // Nowhere to go: left where it is, and found again when its login is signed in again (`restoreParked`).
    // Parked once: its first instant stands, so a standing wait never rewrites the ledger every sweep.
    const parked =
      recorded?.phase === 'parked' ? memory : withEnd(memory, key, endRecord(subject, 'parked', undefined, nowMs));
    const ownOnly = choice.tried.length === 1 && choice.tried[0]?.runtime === subject.agent;
    const words = ownOnly ? `${choice.tried[0]?.why}.` : `no login could take it. ${triedLine(choice.tried)}`;
    // Recorded once under Recent actions, and NOT told to the owner here: one login ending is one item for the whole login
    // ("claude-4 needs signing in again — 5 moved, 2 waiting"), which Logins' notices raise, never one notice per ferret.
    const detail = `Not moved although ${because}: ${words} It stays where it is and carries on by itself once ${subject.agent} is signed in again.`;
    const cause: LeadCause = {
      kind: 'cannot_move',
      from: subject.agent,
      because,
      why: {
        code: 'parked',
        words,
        ...(subject.loginId === undefined ? {} : { login: subject.loginId }),
        ...(goesOnAlone(subject.mode, config) ? { resumesItself: true } : {}),
      },
    };
    const reason = ownOnly ? 'not_moved' : 'no_target';
    // A move that failed onto a login that has since gone is the same episode: its ONE report, not another under its own key.
    // No login has room: the ferret is one open stop of the ladder (its parent asked, every lead above told once, then the owner's own
    // item of Logins), in the place of the one line to its lead. (An ended login always has its id: the ferret is found by it.)
    const stopped = await reportEndedStop(
      this.ports.stops,
      {
        ferret: { id: subject.id, ...(subject.name === undefined ? {} : { name: subject.name }) },
        login: subject.agent,
        loginId: subject.loginId ?? subject.agent,
        signIn: subject.signIn ?? 0,
        tried: choice.tried,
        nowMs,
      },
      key,
      this.ports.mask,
    );
    if (failed.length === 0) {
      if (stopped === 'reported') return this.hold(subject, parked, nowMs, reason, detail);
      return await this.holdAndLead(subject, parked, nowMs, reason, detail, cause);
    }
    const held = this.hold(subject, parked, nowMs, reason, detail);
    return {
      ...held,
      memory: await this.reportExhausted(
        subject,
        held.memory,
        nowMs,
        config,
        `${subject.id} could not be moved`,
        detail,
        cause,
        [],
        stopped === 'reported',
      ),
    };
  }

  /**
   * Logins or Runtimes cannot answer, so no login can be chosen: no move on unknown facts. Unlike an error this is a
   * RETRYABLE hold (not in {@link STICKY_REASONS}): the ferret is listed once, the key is remembered in the ledger (so
   * a restart does not list it again), and the sweep after the provider is back moves it.
   */
  private async holdUnavailable(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    error: FactsUnavailableError,
  ): Promise<Considered> {
    const because = becauseOf(subject);
    const detail = `Not moved although ${because}: ${error.message}. It stays where it is, and the Warden tries again on the next sweep.`;
    const held = this.hold(subject, memory, nowMs, 'unavailable', detail);
    if (held.action !== undefined) {
      this.ports.journal.record('fleet.warden_auto_move_unavailable', {
        sessionId: subject.id,
        message: error.message,
      });
      await this.listFailed(subject.id, detail);
    }
    return held;
  }

  /** Record a reason the ferret was not moved, once per episode. */
  /**
   * Whether the ferret has NO conversation a move could resume: none recorded, or its absence proved (the read a move judges first).
   * Only that counts: a read that fails, a harness that cannot tell, or a port that is not served never blocks anything.
   */
  private async nothingToResume(sessionId: string): Promise<boolean> {
    const read = await this.ports.conversationOf?.(sessionId).catch(() => undefined);
    return read !== undefined && (read.id === undefined || read.present === false);
  }

  /**
   * ONE broken login is ONE line for the owner: while a question "Move X to Y?" stands OPEN (Asks says it) for a ferret on a login that did not
   * start (the question says so in its words), the login's own item is not open beside it; with no question open it stands again, as before.
   */
  private async settleLoginItems(stored: AutoMoveMemory, nowMs: number): Promise<void> {
    if (!anyStruckNow(stored, nowMs) || this.ports.loginBroken === undefined) return;
    const known = await this.ports.facts().catch(() => undefined);
    if (known === undefined) return;
    for (const [login, failed] of Object.entries(stored.loginFailed ?? {})) {
      if (!loginFailedNow(stored, login, nowMs)) continue;
      const runtime = known.runtimes.find(each => each.credential.id === login);
      if (runtime === undefined) continue;
      // The look that ended was whole: who waited at it is who waits now. A ferret that went on, stopped or was deleted is no longer in it.
      const standing = this.waitingOnStruck.get(login);
      if (standing !== undefined && this.advanceWaiting(standing, nowMs))
        await this.raiseWaiting(login, runtime.wrapper, standing);
      // ASKS says whether a question is open (the Warden's own memory keeps an old entry for as long as the ferret is there, answered or not); a
      // read that fails changes nothing at this look.
      let asked = false;
      let unknown = false;
      for (const [id, session] of Object.entries(stored.sessions)) {
        const question = session.proposed;
        if (question?.askId === undefined || question.from !== runtime.wrapper) continue;
        const seen = await this.ports.approvals(id, question.from, 0, question.askId).catch(() => undefined);
        if (seen === undefined) unknown = true;
        else if (seen.open >= 1 && seen.answeredYes === undefined) asked = true;
      }
      if (unknown && !asked) continue;
      const hidden = this.itemHidden.get(login) !== undefined;
      if (asked && !hidden) {
        this.itemHidden.set(login, this.returned);
        await this.ports.loginBroken.clear(login, 'A question asks where its ferret goes.').catch(() => undefined);
      } else if (!asked && hidden) {
        this.itemHidden.delete(login);
        this.returned += 1;
        const waiting = this.waitingOnStruck.get(login);
        if (waiting === undefined)
          await this.ports.loginBroken
            .raise(login, runtime.wrapper, (instantMs(failed.at) ?? nowMs) + HOUR_MS, undefined, 0, this.returned)
            .catch(() => undefined);
        else {
          waiting.again = this.returned;
          await this.raiseWaiting(login, runtime.wrapper, waiting, true);
        }
      }
    }
  }

  /**
   * A ferret the list says waits at a limit, that this look READS and finds at no limit: it works again (by a person, new money, a reset
   * that came early), and the owner's item does not name it. One that could not be read (it is not in the fleet) stays as it was. Total.
   */
  private async dropWorkingWaiters(fleet: readonly WardenSessionView[]): Promise<void> {
    const listed = await this.ports.waiting?.().catch(() => undefined);
    for (const id of listed ?? []) {
      const view = fleet.find(each => each.config.id === id);
      if (view !== undefined && view.state.status !== 'rate_limited')
        await this.ports.unlist?.(id).catch(() => undefined);
    }
  }

  /** The Warden is off: whatever it listed as waiting at a limit leaves the owner's item. Total. */
  private async closeWaitingList(): Promise<void> {
    const listed = await this.ports.waiting?.().catch(() => undefined);
    for (const id of listed ?? []) await this.ports.unlist?.(id).catch(() => undefined);
  }

  /** Switched off: each ferret at a usage limit is listed as waiting for its login (until its reset, when a reading gave one). Total. */
  private async listWaitingAtLimit(
    fleet: readonly WardenSessionView[],
    config: WardenConfig,
    nowMs: number,
  ): Promise<void> {
    let memory = await this.load();
    for (const view of fleet) {
      if (view.state.status !== 'rate_limited' || isWardenWork(view)) continue;
      const subject = subjectOf(view, 'rate_limited');
      if (subject === undefined) continue;
      const facts = await this.limitFacts(subject, config).catch(() => undefined);
      if (facts === undefined) continue;
      // The episode the ledger fixed at the first find, kept while the ferret stands at that limit: a key made from the clock (or from a
      // reading that moves by a minute) would be a new member at every look, and a line the owner closed would come back.
      const known = recordEpisode(memory, subject, nowMs);
      if (!hasEpisode(memory, subject) || !sameMemory(known, memory)) {
        memory = known;
        await this.ports.ledger.write(memory);
      }
      const episode = episodeKeyOf(memory, subject);
      if (episode === undefined) continue;
      // Moves were switched on a moment ago: the ladder may still hold this ferret's stop, and the owner would read it twice for a look.
      await settleLimitStopOf(
        this.ports.stops,
        memory,
        subject.id,
        'moves between logins are switched off: the list of waiting ferrets says it',
      );
      await this.tell(
        subject,
        `${subject.id} is waiting for its login`,
        `Not moved: moves between logins are switched off, so it stays on ${subject.agent}.`,
        `off|${subject.id}|${episode}`,
        { ...facts, episode },
      ).catch(() => false);
    }
  }

  /**
   * The words of a login's own item, made from who waits NOW and from nothing else: the ferret that found it is named while it still waits,
   * the others are counted, and once it has gone on the item says so (nobody is named, and nothing says that a ferret has stopped).
   */
  private waitingWords(w: {
    readonly first: string;
    readonly firstId: string;
    readonly ids: ReadonlySet<string>;
    readonly seen: ReadonlySet<string>;
    readonly firstGone: boolean;
  }): { readonly ferret?: string; readonly more: number; readonly waits: boolean; readonly key: string } {
    const now = new Set([...w.ids, ...w.seen]);
    const more = now.size - (!w.firstGone && now.has(w.firstId) ? 1 : 0);
    return {
      ...(w.firstGone ? {} : { ferret: w.first }),
      more,
      waits: !w.firstGone || more > 0,
      key: `${w.firstGone ? 'gone' : 'here'}|${String(more)}`,
    };
  }

  /**
   * One look is over and the next has begun: the ferrets found waiting at it are the ones that wait now. Whether anything changed is the
   * caller's to say (`raiseWaiting`).
   */
  private advanceWaiting(w: { ids: Set<string>; seen: Set<string>; lookMs: number }, nowMs: number): boolean {
    if (w.lookMs === nowMs) return false;
    w.ids = w.seen;
    w.seen = new Set();
    w.lookMs = nowMs;
    return true;
  }

  /**
   * Raise the login's item with the words of who waits now: once for each change of the words (or again at once with `force`), and never while
   * a question hides it. Whether it stands after this is the answer; a raise that fails says no.
   */
  private async raiseWaiting(
    login: string,
    wrapper: string,
    w: {
      readonly first: string;
      readonly firstId: string;
      ids: Set<string>;
      seen: Set<string>;
      readonly untilMs: number;
      told: string;
      firstGone: boolean;
      again: number;
    },
    force = false,
  ): Promise<boolean> {
    if (this.ports.loginBroken === undefined) return false;
    if (this.itemHidden.has(login)) return false;
    const words = this.waitingWords(w);
    if (!force && w.told === words.key) return true;
    // The words count as told only after the raise went through: where Asks is away they are tried again at the next call.
    const raised = await this.ports.loginBroken
      .raise(login, wrapper, w.untilMs, words.ferret, words.more, w.again, words.waits)
      .then(() => true)
      .catch(() => false);
    if (raised) w.told = words.key;
    return raised;
  }

  /** A login did not start with this ferret on it: the item names it (or counts it), whoever asked for the move. True when the item stands. */
  private async nameStruck(target: FleetRuntimeView, subject: AutoMoveSubject, nowMs: number): Promise<boolean> {
    const login = target.credential.id;
    const old = this.waitingOnStruck.get(login);
    const entry = old ?? {
      first: subject.name ?? subject.id,
      firstId: subject.id,
      ids: new Set([subject.id]),
      seen: new Set([subject.id]),
      untilMs: nowMs + HOUR_MS,
      lookMs: nowMs,
      told: '',
      firstGone: false,
      again: 0,
    };
    if (old === undefined) this.waitingOnStruck.set(login, entry);
    // An owner's Yes has its own clock: only a round (a sweep, the revive's looks) advances the look, this one puts its ferret in.
    else entry.seen.add(subject.id);
    return await this.raiseWaiting(login, target.wrapper, entry, old === undefined);
  }

  /** A ferret has gone on from a login that did not start: its words say so at once. */
  private async wentOnFromStruck(subject: AutoMoveSubject): Promise<void> {
    const known = await this.ports.facts().catch(() => undefined);
    const from = known?.runtimes.find(runtime => runtime.wrapper === subject.agent);
    const entry = from === undefined ? undefined : this.waitingOnStruck.get(from.credential.id);
    if (from === undefined || entry === undefined) return;
    entry.ids.delete(subject.id);
    entry.seen.delete(subject.id);
    if (subject.id === entry.firstId) entry.firstGone = true;
    await this.raiseWaiting(from.credential.id, from.wrapper, entry);
  }

  private hold(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    reason: string,
    detail: string,
    outcome: 'held' | 'failed' = 'held',
  ): Considered {
    const key = autoMoveHoldKey(subject, reason);
    const session = sessionMemory(memory, subject.id);
    if (session.held === key) return { memory, moved: false, refused: detail };
    return {
      memory: withSession(memory, subject.id, entry => ({ ...entry, held: key })),
      refused: detail,
      action: {
        at: isoFromMs(nowMs),
        sessionId: subject.id,
        action: 'failover',
        outcome,
        by: 'warden',
        actor: 'auto',
        fromAgent: subject.agent,
        detail,
      },
      moved: false,
    };
  }

  /** Record it once, and tell the owner the first time: this is a reason only they can clear. The lead hears it too. */
  private async holdAndTell(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    reason: string,
    detail: string,
    cause: LeadCause,
  ): Promise<Considered> {
    const held = await this.holdAndLead(subject, memory, nowMs, reason, detail, cause);
    // A login's end is ONE item for the whole login (Logins' notices), never one notice per ferret.
    if (held.action !== undefined && subject.trigger !== 'login_ended')
      await this.tell(subject, `${subject.id} could not be moved`, detail, undefined, { kind: 'failed' });
    return held;
  }

  /**
   * Record it once ({@link hold}), and tell the lead the first time (same key, so once per episode). The owner is told by the
   * caller where it has an item of their own for it; the lead's telling reaches the owner's list only when nobody leads the ferret
   * and the owner has no such item.
   */
  private async holdAndLead(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    reason: string,
    detail: string,
    cause: LeadCause,
    outcome: 'held' | 'failed' = 'held',
  ): Promise<Considered> {
    const held = this.hold(subject, memory, nowMs, reason, detail, outcome);
    // Derive the outbox independently of action dedupe: a failed first report write cannot lose a sticky hold.
    await this.toLead(subject.id, autoMoveHoldKey(subject, reason) + ':' + episodeOf(subject, nowMs), cause);
    return held;
  }

  /** Whether the machine holds no other runtime of the ferret's program (a family, not a spelling: `claude-code` is `claude`). */
  private async onlyLoginOfItsProgram(subject: AutoMoveSubject): Promise<boolean> {
    const family = harnessFamily(subject.harness);
    const same = (await this.ports.facts()).runtimes.filter(runtime => harnessFamily(runtime.harness) === family);
    return same.length <= 1;
  }

  /**
   * The facts of a ferret that waits for a login: when its limit resets (a reading's own time), whether the Warden resumes it by
   * itself then, and which other logins were looked at (none when there was no other login set up).
   */
  private async limitFacts(subject: AutoMoveSubject, config: WardenConfig, cause?: LeadCause): Promise<FailedFacts> {
    const triedRaw = cause?.kind === 'cannot_move' && cause.why.code === 'no_login' ? cause.why.tried : undefined;
    // "No other login is set up" is said only when the ferret's own login really is the only one of its program (counted by family);
    // if that cannot be read, or another login of the family exists, nothing is said about the logins that were looked at.
    const tried =
      triedRaw === NO_OTHER_LOGINS && !(await this.onlyLoginOfItsProgram(subject).catch(() => false))
        ? undefined
        : triedRaw;
    const reset = subject.resetAt !== undefined && subject.resetAt > 0 ? subject.resetAt : undefined;
    return {
      kind: 'waiting',
      ...(reset === undefined ? {} : { resetAtMs: reset }),
      // Only while resuming is allowed now and nobody holds the ferret: a held ferret is not resumed by itself.
      ...(reset !== undefined &&
      goesOnAlone(subject.mode, config) &&
      (await this.holdNow(subject.id).catch(() => 'unread')) === undefined
        ? { resumesItself: true }
        : {}),
      ...(tried === undefined ? {} : { looked: tried === NO_OTHER_LOGINS ? NO_OTHER_LOGIN : tried }),
    };
  }

  /** Whether the Warden resumes this ferret by itself at its reset, now: automatic, resuming allowed, not held. `undefined`: not read. */
  async resumesItself(sessionId: string, mode: string, config: WardenConfig): Promise<boolean | undefined> {
    if (!goesOnAlone(mode, config)) return false;
    const held = await this.holdNow(sessionId).catch(() => 'unread' as const);
    return held === undefined;
  }

  /** The facts with the text they carry masked the way the detail is; text that cannot be masked is dropped, never shown raw. */
  private async maskedFacts(facts: FailedFacts): Promise<FailedFacts> {
    if (facts.looked === undefined || facts.looked === '' || this.ports.mask === undefined) return facts;
    const looked = await this.ports.mask(facts.looked).catch(() => undefined);
    const { looked: _raw, ...rest } = facts;
    return looked === undefined ? rest : { ...rest, looked };
  }

  /**
   * Put the ferret on the ONE machine notice of ferrets that wait or could not move; `true` only when that succeeded (a refusal or a
   * failure is `false`, never thrown). The ferret gets no notice of its own.
   */
  private async tell(
    subject: AutoMoveSubject,
    title: string,
    detail: string,
    key: string | undefined,
    facts: FailedFacts,
  ): Promise<boolean> {
    const safeDetail = this.ports.mask === undefined ? detail : await this.ports.mask(detail).catch(() => undefined);
    if (safeDetail === undefined) return false;
    return await this.ports
      .notifyOwner({
        sessionId: subject.id,
        trigger: subject.trigger,
        title,
        facts: await this.maskedFacts({ ...facts, trigger: subject.trigger }),
        ...(key === undefined ? {} : { key }),
        ...fitOwnerNotice({
          subject: safeDetail,
          // Only a quota trigger is told: a `login_ended` ferret is parked (P5), never told here. It has no notice of its own.
          why: 'It is listed on the one notice of ferrets that wait for a login or could not move.',
        }),
      })
      .then(
        () => true,
        () => false,
      );
  }
}

/** What the owner reads when their Approve meets something of theirs that is still open: what is in the way, and what to do. */
const notMovedYet = (reason: string, byItself = false): string =>
  `Not moved yet: ${reason}. ${byItself ? 'It moves by itself when that is done.' : 'When that is done, press Approve again.'}`;

/** The hold's sentence: after an owner's Approve it says what to do; the Warden's own look says why it did not move. */
const ownerWords = (approved: boolean, because: string, reason: string, byItself = false): string =>
  approved ? notMovedYet(reason, byItself) : `Not moved although ${because}: ${reason}.`;
