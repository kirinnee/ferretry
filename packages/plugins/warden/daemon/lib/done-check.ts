/**
 * THE DONE CHECK (Warden › Lifecycle, case 5): a ferret that finished and never said so.
 *
 * ═══ WHAT IT DOES ═══
 *
 * A ferret idles at its prompt AND its task shows it finished (a PR of the task is merged, or the task is closed) → asked once
 * "are you done?"; no reply in 10 minutes → stopped (a normal stop: its session and work folder stay as they are) and its lead
 * is told once. A REVIEWER is stopped within 10 minutes of going idle: asked at 5 minutes idle, stopped at the first look at or
 * after 9 minutes idle (one look short of ten) or 5 minutes after the question, whichever is first.
 *
 * ═══ NO PROOF MEANS NO STOP ═══
 *
 * Every missing, stale, unreadable or changed fact is a refusal. A stop is made only through Ferrets' CONDITIONAL stop,
 * which asks the check again inside the ferret's own queue: the same launch (the runner handle), the same idle turn, a
 * complete roster, a positive fresh idle prompt, the same task evidence and the owner's setting still on.
 *
 * The task evidence is Board's current-work reading: a PR that is open, of unknown state or closed unmerged (a cached
 * closed state cannot be proved still current) refuses.
 *
 * A BUILDER that waits for its merge (case 2, "Done, waiting for merge") takes the same ask-once, ten-minute path, once it has said
 * it is finished with the same POSITIVE signal as a reviewer (see below), here a `READY` verdict line for its PR at the head GitHub
 * names now (never `NOT READY`), and: its one open PR is, as GitHub says it NOW (a fresh read through Pulls, made again at the
 * stop), open, NOT a draft, with passing checks (every page of every source read; any page that cannot be read refuses) at that
 * head, its checkout is on that very commit with nothing unpushed (read live), and its task is in the Built lane (Board no longer has a Review lane). The head GitHub names
 * is part of the episode's key, so a push by anybody after the question is another fact. GAP (declared): "ready" is a non-draft PR
 * with passing checks (no review state).
 *
 * A REVIEWER (case 6) is finished when its task sits in a lane where work is being done or proved (Board's lanes no longer
 * have a Review lane or a document test: the verdict below is the evidence) AND the PR it reviews is still open (an
 * unknown, closed or merged PR, or none, refuses) AND its own checkout, when it has one, is clean with nothing ahead of its
 * upstream (read live; unknown refuses). It then takes the same ask-once path with a five-minute reply window that never runs past one look short of ten minutes from idle. A reviewer that ran `signal done` is
 * not this check's: Ferrets' own `signal done` already stops its pane.
 *
 * It is a suspect only once it has said it is finished, and that is a POSITIVE signal, never "it wrote to its lead": a VERDICT LINE
 * for THIS PR at the PR's CURRENT head (the fleet's convention, `<PR> …: READY @<head>` or `NOT READY @<head>`, read by
 * {@link verdictOf}) in a message that ORIGINATED in the ferret's CURRENT launch, at any time before the stop check. THE RULE IS
 * ONE: the message's own origin (the earlier of when Mailbox accepted it and the instant its delivery record cites as the
 * origin, `originatedAt`) is at or after the start of the current launch (the latest `start` or `revive` line of the ferret's
 * cause record). WHEN Mailbox delivered it does not matter: a ferret that produced an exact verdict for this PR at GitHub's
 * current head is finished, however late the lead's transcript took it (owner-delegated decision, lead sakura: late delivery is
 * WAIVED as a safety issue). A progress update ("still running tests, no verdict yet"), a verdict for another PR or an older head,
 * one from a PRIOR launch (a relaunch with no new verdict is left alone), or none at all shows nothing finished. The head
 * GitHub names is read afresh (Pulls) and is part of the episode's key, so a push after the verdict, or after the question, is
 * another fact. GAPS (declared): the launch's start is the cause line written just BEFORE the launch, so a live pane being
 * replaced can still send in the instant between that line and its release; a launch whose cause record is not read in full
 * (damaged, absent or unavailable) refuses; a verdict is the ferret's word, not a proof that the review is right; and a test
 * started after a verdict within the launch is not seen. The ask-once path (any activity after the question is a reply) is the
 * last guard.
 *
 * ═══ WHEN IT DOES NOTHING (every one is a test) ═══
 *
 * A ferret the owner started (interactive), one that declared a wait or long work, one that said it is done, one with a live
 * helper under it, one with an unread or queued message (a passive notice counts until a turn carried it), one whose screen
 * anybody holds, and any ferret whose facts cannot be read.
 *
 * ═══ ONE QUESTION, EVER, PER EPISODE ═══
 *
 * An episode is one ferret on one launch for one task fact. It is a durable record written BEFORE each step, one episode at
 * a time, so a restart never asks twice and never stops a ferret that was not given the chance to answer: a record found
 * mid-question is read as answered. ANY activity (the idle turn changed) is a reply: the episode is closed as `answered`.
 *
 * Pure: the ferret's facts and the memory arrive through the arguments; `done-check-service.ts` does the reading and acting.
 */

import { drivenMayRun } from './interactive-gate.ts';
import { instantMs } from './time.ts';

/** The key the episodes are kept under in the Warden's state file. */
export const DONE_CHECK_REF = 'warden:done-check';

/** How long a ferret must sit idle at its prompt before it is looked at. */
export const DONE_IDLE_MS = 5 * 60_000;

/** How long a ferret has to answer "are you done?" before it is stopped. */
export const DONE_REPLY_MS = 10 * 60_000;

/**
 * How long a REVIEWER has to answer, counted from the question's delivery. It is also bounded from the idle instant (see
 * {@link doneStopDueMs}), which is the bound that holds the ten minutes.
 */
export const DONE_REVIEW_REPLY_MS = 5 * 60_000;

/** How long after a reviewer went idle it is stopped at the latest (Case 6). */
export const DONE_REVIEW_WITHIN_MS = 10 * 60_000;

/** How often the done check looks: a step due between two looks is taken at the second, so a deadline is met one look early. */
export const DONE_TICK_MS = 60_000;

/** The most times one stop is tried for one episode; a further one is left to the owner. */
export const DONE_STOP_ATTEMPTS = 3;

/** The most questions, and the most stops, one look may make across the whole fleet. */
export const DONE_MAX_ASKS_PER_LOOK = 2;
export const DONE_MAX_STOPS_PER_LOOK = 2;

/** The one question. */
export const DONE_ASK_MESSAGE =
  'Are you done? If yes, run fy signal done "<result>"; if not, say what you are waiting on. If you are still waiting on a test run or job, reply "still working".';

/** A message the ferret sent its lead that Mailbox delivered, as the lead's ledger shows it. */
export interface DoneReport {
  readonly text: string;
  /**
   * When it ORIGINATED (ms): the earlier of when Mailbox accepted it and the instant its delivery record cites as its origin.
   * Never the instant the lead's transcript took it: that may be long after the ferret sent it.
   */
  readonly originatedAtMs: number;
}

/** A PR as GitHub says it right now. */
interface DonePull {
  readonly number: number;
  readonly state: 'open' | 'closed' | 'merged';
  readonly headSha: string;
  /** Whether GitHub says it is a draft; `undefined` when it did not say (an unknown is not "ready"). */
  readonly draft?: boolean | undefined;
  /** The CI word at its head, every page of every source read; `undefined` when any page could not be read. */
  readonly ci?: string | undefined;
}

/** What the rule reads of a task: its lane's category, its PRs and the project it is on. */
export interface DoneTask {
  readonly id: string;
  readonly category: 'backlog' | 'active' | 'shipped' | 'verify' | 'closed';
  readonly prs: readonly {
    readonly number: number;
    readonly state: 'unknown' | 'open' | 'closed' | 'merged';
    /** When it merged (ms); `undefined` when it has not, or GitHub did not say. */
    readonly mergedAtMs?: number | undefined;
    /** The repository (`owner/name`) and the branch the PR was opened from, as Board last read them: where GitHub is asked afresh. */
    readonly repo?: string | undefined;
    readonly branch?: string | undefined;
  }[];
  /** The project (board) the task is on: where a fresh read of its PR is made; `undefined` when not known. */
  readonly projectId?: string | undefined;
}

/** Everything the rule reads of one ferret, as data. */
export interface DoneFerret {
  readonly sessionId: string;
  readonly name: string;
  /** The runner handle: an episode belongs to one launch, independent of the sweep's asynchronous launch counter. */
  readonly launch: string;
  /** The runner handle of its pane, which Ferrets' conditional stop is judged on; `undefined` when it could not be read. */
  readonly handle: string | undefined;
  readonly state: 'starting' | 'working' | 'idle' | 'stopped';
  readonly mode: 'auto' | 'interactive';
  /** Started for a review (`purpose: review`). */
  readonly reviewer: boolean;
  readonly waiting: boolean;
  /** When declared long work ends, as declared. */
  readonly workingUntil?: string;
  /** It said `signal done`. */
  readonly finished: boolean;
  /**
   * Where its own work stands in Git, read live: `pushed` (its managed checkout is clean, has an upstream and nothing ahead),
   * `none` (it has no managed checkout of its own: the registry was read and holds none for its folder) or `unproven`
   * (dirty, ahead, no upstream, or anything that could not be read).
   */
  readonly work: 'pushed' | 'none' | 'unproven';
  /** The commit its checkout is on, read live with `work`; only a `pushed` checkout names one. */
  readonly workHead?: string | undefined;
  /**
   * What it sent its lead that Mailbox DELIVERED, read whole from the lead's own ledger (its words, when each was accepted and
   * when it was delivered); `undefined` when it has no lead or the ledger could not be read in full. A verdict in them is the
   * only evidence that it finished.
   */
  readonly reports?: readonly DoneReport[] | undefined;
  /** When its CURRENT launch began (ms): the latest `start` or `revive` cause; `undefined` when it could not be read in full. */
  readonly launchStartMs?: number | undefined;
  /**
   * Its one open PR as GitHub says it NOW (a fresh read through Pulls, made with the facts and so again at the stop): the PR's
   * number, state and head commit; `undefined` when the task has not exactly one open PR, GitHub could not be asked or did not
   * name that PR.
   */
  readonly pull?: DonePull | undefined;
  /** When its turn ended and it sat at a POSITIVELY idle prompt (`your-turn`); `undefined` when it is not provably there. */
  readonly idleSince?: string;
  /** Live ferrets started under it, however deep. */
  readonly liveHelpers: number;
  /** A message to it is unread or queued; `unknown` when that could not be read. */
  readonly pending: 'none' | 'some' | 'unknown';
  /** Why a person's hands are on it (a terminal, a page, an input), or `undefined`; a check that could not be made answers a reason. */
  readonly held: string | undefined;
  /** Its task; `undefined` when it has none or it could not be read. */
  readonly task: DoneTask | undefined;
}

/** A ferret that looks done, and why. */
interface DoneSuspect {
  /** The task and fact this rests on: one episode per key. */
  readonly key: string;
  /** The fact as a clause for the lead ("its PR #12 is merged"). */
  readonly text: string;
  /** How long it has to answer the question before it is stopped. */
  readonly replyMs: number;
}

export type DoneVerdict = { readonly suspect: DoneSuspect } | { readonly refuse: string };

const refuse = (why: string): DoneVerdict => ({ refuse: why });

/** Whether a ferret has idled at its prompt long enough to be looked at; the cheap test made before anything is read of it. */
export const idleLongEnough = (idleSince: string | undefined, nowMs: number): boolean => {
  const since = idleSince === undefined ? undefined : instantMs(idleSince);
  return since !== undefined && nowMs - since >= DONE_IDLE_MS;
};

/** One verdict line of the fleet's convention: `<PR> …: READY @<head>` or `<PR> …: NOT READY @<head>`, the PR as a number (`PR 4060`, `#4060` or `4060`). */
const VERDICT_LINE = /^\s*(?:PR\s*)?#?(\d+)\b[^\n]*?:\s*(NOT READY|READY)\s*@([0-9a-fA-F]{7,40})[\s.]*$/u;

/** Whether two commit ids are the same commit (either may be an abbreviation of at least seven digits). */
const sameCommit = (a: string | undefined, b: string | undefined): boolean => {
  if (a === undefined || b === undefined || a.length < 7 || b.length < 7) return false;
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  return x.startsWith(y) || y.startsWith(x);
};

/**
 * The verdict the ferret gave on PR `pr` in its CURRENT launch, or `undefined`: the LAST verdict line for that PR in any
 * delivered message that originated at or after the launch's start, and only when it names `head`, the PR's head commit as GitHub
 * says it now. When it was delivered is not read. A progress update, another PR's or an older head's verdict, a message from a
 * prior launch, and a ferret whose launch start is not known are not a verdict.
 */
export function verdictOf(
  ferret: Pick<DoneFerret, 'reports' | 'launchStartMs'>,
  pr: number,
  head: string,
): 'READY' | 'NOT READY' | undefined {
  const start = ferret.launchStartMs;
  if (start === undefined || ferret.reports === undefined) return undefined;
  const inLaunch = ferret.reports
    .filter(report => report.originatedAtMs >= start)
    .sort((a, b) => a.originatedAtMs - b.originatedAtMs);
  let latest: { readonly word: 'READY' | 'NOT READY'; readonly head: string } | undefined;
  for (const report of inLaunch)
    for (const line of report.text.split(/\r?\n/u)) {
      const match = VERDICT_LINE.exec(line);
      if (match?.[1] === undefined || Number(match[1]) !== pr) continue;
      latest = { word: match[2] === 'READY' ? 'READY' : 'NOT READY', head: match[3] ?? '' };
    }
  return latest !== undefined && sameCommit(latest.head, head) ? latest.word : undefined;
}

/**
 * A reviewer whose task is in a lane where a review happens AND a verdict for its PR at that PR's current head, originated in its current
 * launch: its PR is open (GitHub says so now), and its own checkout (if any) holds nothing unpushed.
 *
 * DESIGN (lead decision): that verdict line IS the reviewer's done signal. The fleet convention is that the verdict is sent LAST, so a
 * report is not also required to be linked. A reviewer still awaiting a background result is protected by the ask, not by a second
 * proof: Warden asks once, and a ferret that is waiting answers it (any activity after the ask ends the episode), so nothing is stopped.
 * The PR is read from `task.prs`, which is only the task's CURRENT PRs (`doneTaskOf`: Board's `livePrs`); an older spec's PR is never it.
 */
function reviewVerdict(
  task: DoneTask,
  ferret: Pick<DoneFerret, 'work' | 'reports' | 'launchStartMs' | 'pull'>,
): DoneVerdict {
  const { work, pull } = ferret;
  if (task.prs.length !== 1 || task.prs.some(pr => pr.state !== 'open'))
    return refuse('the PR it reviews is not provably the one open PR of its task');
  const [pr] = task.prs;
  if (pr === undefined || pull === undefined || pull.number !== pr.number || pull.state !== 'open')
    return refuse('GitHub did not say, just now, that the PR it reviews is open');
  if (verdictOf(ferret, pr.number, pull.headSha) === undefined)
    return refuse(
      'nothing shows its review is in: it sent its lead no verdict for this PR at its current head in its launch',
    );
  if (work === 'unproven') return refuse('its own work is not pushed, or could not be read');
  return {
    suspect: {
      key: `${task.id}:review:${pr.number}:${pull.headSha}`,
      text: `its review of PR #${pr.number} is in: it sent its lead a verdict for the PR’s current head`,
      replyMs: DONE_REVIEW_REPLY_MS,
    },
  };
}

/**
 * Whether the task sits in a lane where a review can be given: Board's lanes no longer name a Review lane, so a reviewer's task
 * is read in any lane where work is being done, is built or is being proved. A task still to be started, or closed, is not one.
 */
export const reviewLane = (task: Pick<DoneTask, 'category'>): boolean =>
  task.category === 'active' || task.category === 'shipped' || task.category === 'verify';

/**
 * Whether the task sits in the lane where a built task waits for its merge: Board's Review lane is retired and a built task is in
 * Built (category `shipped`). Any other lane is not one: a builder still working, or a task proving a merge, is left alone.
 */
export const waitingLane = (task: Pick<DoneTask, 'category'>): boolean => task.category === 'shipped';

/**
 * A builder that waits for its PR to be merged (Case 2): it delivered a `READY` verdict for its PR at the head GitHub names now
 * (a progress update or a `NOT READY` is not "done"); GitHub says NOW that its one PR is open, NOT a draft, with passing
 * checks at that head; its checkout is on that very commit with nothing unpushed; and its task is in the Built lane (Board no longer has a Review lane). The head is in the key
 * and the facts are read again at the stop, so a push, or a conversion to draft, after the question is another fact and no stop
 * follows the old one. A reviewer's open PR is the one it reviews: never its own work.
 */
function waitingVerdict(
  task: DoneTask,
  open: DoneTask['prs'],
  ferret: Pick<DoneFerret, 'reviewer' | 'work' | 'workHead' | 'pull' | 'reports' | 'launchStartMs'>,
): DoneVerdict {
  const [pr] = open;
  if (ferret.reviewer || pr === undefined || open.length !== 1) return refuse('its task has an open PR');
  if (!waitingLane(task)) return refuse('its task is not in the Built lane');
  const { pull } = ferret;
  if (pull === undefined || pull.number !== pr.number || pull.state !== 'open')
    return refuse('GitHub did not say, just now, that its PR is open');
  if (verdictOf(ferret, pr.number, pull.headSha) !== 'READY')
    return refuse(
      'nothing shows its work is finished: it sent its lead no READY verdict for this PR at its current head in its launch',
    );
  if (pull.draft !== false) return refuse('GitHub does not say, just now, that its PR is not a draft');
  if (pull.ci !== 'passing') return refuse('GitHub does not say its PR’s checks pass at its head, over every page');
  if (ferret.work !== 'pushed' || !sameCommit(ferret.workHead, pull.headSha))
    return refuse('its work is not pushed, or its checkout is not on the commit GitHub names as its PR’s head');
  return {
    suspect: {
      key: `${task.id}:ready:${pr.number}:${pull.headSha}`,
      text: `its PR #${pr.number} is ready and waits for its merge`,
      replyMs: DONE_REPLY_MS,
    },
  };
}

/** What the task shows, as a suspect, or why it shows nothing. */
function taskVerdict(
  task: DoneTask,
  ferret: Pick<DoneFerret, 'reviewer' | 'work' | 'workHead' | 'reports' | 'launchStartMs' | 'pull'>,
): DoneVerdict {
  const { reviewer } = ferret;
  // A reviewer's review is given while the PR it reviews is still open: that PR is not its own work.
  if (reviewer && reviewLane(task)) return reviewVerdict(task, ferret);
  // A PR of unknown state, or a closed one whose state cannot be proved current.
  if (task.prs.some(pr => pr.state === 'unknown')) return refuse('a PR of its task is of unknown state');
  if (task.prs.some(pr => pr.state === 'closed'))
    return refuse('a PR of its task is closed and cannot be proved still closed');
  const open = task.prs.filter(pr => pr.state === 'open');
  if (open.length > 0) return waitingVerdict(task, open, ferret);
  const current = task.prs
    .filter(pr => pr.state === 'merged' && pr.mergedAtMs !== undefined)
    .sort((a, b) => (b.mergedAtMs ?? 0) - (a.mergedAtMs ?? 0))[0];
  if (current !== undefined)
    return {
      suspect: {
        key: `${task.id}:pr:${current.number}`,
        text: `its PR #${current.number} is merged`,
        replyMs: DONE_REPLY_MS,
      },
    };
  if (task.category === 'closed')
    return { suspect: { key: `${task.id}:closed`, text: 'its task is closed', replyMs: DONE_REPLY_MS } };
  return refuse('its task is still open');
}

/** Whether this ferret looks done, or why it must be left alone. */
export function doneVerdict(ferret: DoneFerret, nowMs: number): DoneVerdict {
  if (ferret.state !== 'idle') return refuse('it is not idle at its prompt');
  if (!drivenMayRun('done-check', ferret.mode)) return refuse('it is an interactive ferret');
  if (ferret.waiting) return refuse('it declared a wait');
  if (ferret.finished) return refuse('it said it is done');
  if (ferret.workingUntil !== undefined) {
    const until = instantMs(ferret.workingUntil);
    if (until === undefined) return refuse('its declared long work could not be read');
    if (nowMs < until) return refuse('it declared long work that has not ended');
  }
  if (!idleLongEnough(ferret.idleSince, nowMs)) return refuse('it is not provably idle at its prompt for long enough');
  if (ferret.handle === undefined) return refuse('its launch could not be told');
  if (ferret.liveHelpers > 0) return refuse('it leads a live helper');
  if (ferret.pending !== 'none') return refuse('a message to it is unread or queued, or could not be read');
  if (ferret.held !== undefined) return refuse(ferret.held);
  if (ferret.task === undefined) return refuse('it has no task that could be read');
  return taskVerdict(ferret.task, ferret);
}

// ── the durable episode ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * Where an episode stands:
 *
 *   asking     the question is about to be typed: a crash here is read as answered (never a second question, never a stop)
 *   asked      the question was DELIVERED at `at`; no reply by `at + replyMs` → stop
 *   stopping   the stop is about to be made
 *   stopped    it ended; its lead is owed one word
 *   told       the lead has been told: the record stays until the ferret is gone or launched again
 *   answered   it replied, or the question could not be proved delivered: never asked or stopped again for this fact
 */
type DonePhase = 'asking' | 'asked' | 'stopping' | 'stopped' | 'told' | 'answered';

export interface DoneEpisode {
  readonly launch: string;
  /** The runner handle the question was asked on: the conditional stop is of this launch alone. */
  readonly handle: string;
  readonly key: string;
  readonly phase: DonePhase;
  /** The instant its idle turn began (ms): any other value later is activity, and so a reply. */
  readonly idleAt: number;
  /** When the phase was entered (ms). */
  readonly at: number;
  readonly attempts: number;
  /** The fact as a clause, kept for the lead's word after the task may have moved on. */
  readonly text: string;
  /** How long it had to answer the question (ms), fixed when the question was asked. */
  readonly replyMs: number;
}

export type DoneMemory = Readonly<Record<string, DoneEpisode>>;

const PHASES: readonly DonePhase[] = ['asking', 'asked', 'stopping', 'stopped', 'told', 'answered'];

/** An episode as the machine-members store keeps it: a row of strings. */
const encodeEpisode = (episode: DoneEpisode): readonly string[] => [
  episode.launch,
  episode.handle,
  episode.key,
  episode.phase,
  String(episode.idleAt),
  String(episode.at),
  String(episode.attempts),
  episode.text,
  String(episode.replyMs),
];

/** What a row that does not read stands for: answered, so the ferret is never asked again. */
const UNREADABLE: DoneEpisode = {
  launch: '',
  handle: '',
  key: '',
  phase: 'answered',
  idleAt: 0,
  at: 0,
  attempts: 0,
  text: '',
  replyMs: DONE_REPLY_MS,
};

/**
 * The memory as stored. A row that does not read is KEPT as `answered`, never dropped: forgetting it would let the ferret be
 * asked again.
 */
export function decodeMemory(raw: Readonly<Record<string, readonly string[]>>): DoneMemory {
  const memory: Record<string, DoneEpisode> = {};
  for (const [sessionId, row] of Object.entries(raw)) {
    const [launch, handle, key, phase, idleAt, at, attempts, text, replyMs] = Array.isArray(row) ? row : [];
    const phaseRead = PHASES.find(each => each === phase);
    const readable =
      typeof launch === 'string' &&
      typeof handle === 'string' &&
      typeof key === 'string' &&
      phaseRead !== undefined &&
      Number.isFinite(Number(idleAt)) &&
      Number.isFinite(Number(at)) &&
      Number.isFinite(Number(attempts)) &&
      typeof text === 'string' &&
      (replyMs === undefined || (Number.isFinite(Number(replyMs)) && Number(replyMs) > 0));
    memory[sessionId] = readable
      ? {
          launch: /^L\d+$/.test(launch) ? handle : launch,
          handle,
          key,
          // Old counter-based identities cannot prove this launch: keep their receipt, but never stop from it.
          phase: /^L\d+$/.test(launch) ? 'answered' : phaseRead,
          idleAt: Number(idleAt),
          at: Number(at),
          attempts: Number(attempts),
          text,
          // A row kept before the window was recorded had the longer one.
          replyMs: replyMs === undefined ? DONE_REPLY_MS : Number(replyMs),
        }
      : UNREADABLE;
  }
  return memory;
}

export const encodeMemory = (memory: DoneMemory): Readonly<Record<string, readonly string[]>> =>
  Object.fromEntries(Object.entries(memory).map(([sessionId, episode]) => [sessionId, encodeEpisode(episode)]));

/** What the owner lets the Warden do alone: the question is a nudge, the stop is a kill (the stuck ladder's own two). */
export interface DoneMay {
  readonly ask: boolean;
  readonly stop: boolean;
}

/** What to do for one ferret this look. */
export type DoneStep =
  | { readonly do: 'none' }
  | { readonly do: 'forget' }
  | { readonly do: 'keep'; readonly episode: DoneEpisode }
  | { readonly do: 'ask'; readonly episode: DoneEpisode }
  | { readonly do: 'stop'; readonly episode: DoneEpisode }
  /** `unproven`: it ended while a stop was being made, and whether that stop ended it is not known. */
  | { readonly do: 'tell'; readonly episode: DoneEpisode; readonly unproven?: boolean };

/** The reason a stop is recorded with. */
export const doneStopReason = (episode: Pick<DoneEpisode, 'text' | 'replyMs'>): string =>
  `done: ${episode.text}, no reply in ${episode.replyMs / 60_000} min`;

/**
 * The instant a question's reply window ends and the stop is due (ms). Ten minutes for any ferret is counted from the question's
 * delivery. A REVIEWER asked on time (within two looks of the five-minute idle mark) is stopped at the earlier of its own reply
 * window and one look short of ten minutes from the instant it went idle: the first look at or after that is at most ten minutes
 * after the idle instant, however far into a minute it went idle. A question delivered later than that (a ferret first seen long
 * idle, a daemon that was down) has already missed the ten minutes, so it keeps its whole reply window: it is never stopped on the
 * look right after it is asked.
 */
export const doneStopDueMs = (episode: Pick<DoneEpisode, 'at' | 'idleAt' | 'replyMs'>): number => {
  const replyEnds = episode.at + episode.replyMs;
  const onTime = episode.at <= episode.idleAt + DONE_IDLE_MS + 2 * DONE_TICK_MS;
  return episode.replyMs === DONE_REVIEW_REPLY_MS && onTime
    ? Math.min(replyEnds, episode.idleAt + DONE_REVIEW_WITHIN_MS - DONE_TICK_MS)
    : replyEnds;
};

/** The instant of an idle turn (ms), or `undefined`. */
const idleMs = (ferret: DoneFerret): number | undefined =>
  ferret.idleSince === undefined ? undefined : instantMs(ferret.idleSince);

/**
 * What one ferret's look comes to. `ferret` is `undefined` when it is known to be gone from the fleet.
 * Total; the caller makes the step (and checks again, live, just before it).
 */
export function decideDone(
  ferret: DoneFerret | undefined,
  episode: DoneEpisode | undefined,
  nowMs: number,
  may: DoneMay,
): DoneStep {
  if (episode !== undefined) return decideWithEpisode(ferret, episode, nowMs, may);
  if (ferret === undefined) return { do: 'none' };
  const verdict = doneVerdict(ferret, nowMs);
  const handle = ferret.handle;
  if (!('suspect' in verdict) || handle === undefined) return { do: 'none' };
  // The question is asked only where the stop that follows it is allowed: never a question the Warden may not follow up.
  if (!(may.ask && may.stop)) return { do: 'none' };
  return {
    do: 'ask',
    episode: {
      launch: ferret.launch,
      handle,
      key: verdict.suspect.key,
      phase: 'asking',
      idleAt: idleMs(ferret) ?? nowMs,
      at: nowMs,
      attempts: 0,
      text: verdict.suspect.text,
      replyMs: verdict.suspect.replyMs,
    },
  };
}

function decideWithEpisode(
  ferret: DoneFerret | undefined,
  episode: DoneEpisode,
  nowMs: number,
  may: DoneMay,
): DoneStep {
  const ended = ferret === undefined || ferret.state === 'stopped';
  // It ended: a stop this check made (or was making) is owed its word to the lead; any other end closes the episode.
  if (ended) {
    if (episode.phase === 'stopped') return { do: 'tell', episode };
    return episode.phase === 'stopping' ? { do: 'tell', episode, unproven: true } : { do: 'forget' };
  }
  // A corrupt receipt has no identity to compare. Keep its conservative answered state until proven gone.
  if (episode.launch === '' || episode.handle === '' || ferret.handle === undefined) return { do: 'none' };
  // Another launch is another ferret's: nothing said or counted before it carries over.
  if (ferret.launch !== episode.launch || ferret.handle !== episode.handle) return { do: 'forget' };
  switch (episode.phase) {
    case 'stopped':
      // Still live on the same launch: the stop has not shown yet, and the lead is owed its word either way.
      return { do: 'tell', episode };
    case 'told':
    case 'answered':
      return { do: 'none' };
    case 'asking':
      // A crash between the record and the receipt: whether it was typed is unknown, so it is never typed again nor followed by a stop.
      return { do: 'keep', episode: { ...episode, phase: 'answered', at: nowMs } };
    case 'stopping':
      // The stop was intended and the ferret is still live: the question already asked stands again, its attempt already counted.
      return { do: 'keep', episode: { ...episode, phase: 'asked' } };
    case 'asked': {
      // Any activity since the question (a turn began, so the idle turn is another) is a reply.
      if (idleMs(ferret) !== episode.idleAt)
        return { do: 'keep', episode: { ...episode, phase: 'answered', at: nowMs } };
      if (nowMs < doneStopDueMs(episode) || !may.stop) return { do: 'none' };
      if (episode.attempts >= DONE_STOP_ATTEMPTS)
        return { do: 'keep', episode: { ...episode, phase: 'answered', at: nowMs } };
      const verdict = doneVerdict(ferret, nowMs);
      return 'suspect' in verdict && verdict.suspect.key === episode.key
        ? { do: 'stop', episode: { ...episode, phase: 'stopping' } }
        : { do: 'none' };
    }
  }
}
