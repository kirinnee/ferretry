/**
 * THE DONE CHECK (Warden › Lifecycle, cases 5 and 6): a ferret that finished and never said so, and a reviewer that
 * idles after its review is in.
 *
 * ═══ WHAT IT DOES ═══
 *
 * A ferret idles at its prompt AND its task shows it finished (a PR merged AFTER the task was last sent back, or the task is
 * closed, or — for a reviewer — the task is in Review with a document linked) → asked once "are you done?"; no reply in
 * 10 minutes → stopped (a normal stop: its session and work folder stay as they are) and its lead is told once.
 *
 * ═══ NO PROOF MEANS NO STOP ═══
 *
 * Every missing, stale, unreadable or changed fact is a refusal. A stop is made only through Ferrets' CONDITIONAL stop,
 * which asks the check again inside the ferret's own queue: the same launch (the runner handle), the same idle turn, a
 * complete roster, a positive fresh idle prompt, the same task evidence and the owner's setting still on.
 *
 * The task evidence is Board's current-work reading, not "a PR once merged": a merge from before the task was sent back is
 * spent; a PR that is open, of unknown state or closed unmerged (a cached closed state cannot be proved still current)
 * refuses; a task whose lane or history cannot be read in full refuses.
 *
 * A BUILDER that waits for its merge (case 2, "Done, waiting for merge") takes the same ask-once, ten-minute path, once it has
 * REPORTED to its lead (the same evidence as a reviewer's verdict: silence shows nothing finished, whatever it may still be
 * testing), and: its one open PR is not a draft, GitHub says NOW (a fresh read through Pulls, made again at the stop) that the PR is
 * open with passing checks at its head, its checkout is on that very commit with nothing unpushed (read live), and its task is in
 * Review. The head GitHub names is part of the episode's key, so a push by anybody after the question is another fact. GAPS
 * (declared): "ready" is a non-draft PR with passing checks (no review state); whether the PR is a draft is Board's last reading
 * (at most 15 minutes old), because Pulls' branch read does not carry it; a test started after the report is not seen.
 *
 * A REVIEWER (case 6) is finished when its task is in Review with a document linked AND the PR it reviews is still open (an
 * unknown, closed or merged PR, or none, refuses) AND its own checkout, when it has one, is clean with nothing ahead of its
 * upstream (read live; unknown refuses). It then takes the same ask-once, ten-minute path. A reviewer that ran `signal done` is
 * not this check's: Ferrets' own `signal done` already stops its pane.
 *
 * It is a suspect only once it has REPORTED: Mailbox delivered a message from it to its lead within {@link DONE_REPORT_MS} before
 * its idle turn began (its verdict). An idle reviewer with an external test still pending, no declared wait and no reply has
 * shown nothing finished, so a document alone (which may be the lead's own link) is not enough: it is left alone. GAP
 * (declared): the report's words are not read, so a progress message to the lead in that window also counts, and a test
 * started after a report within the window is not seen; both leave the ask-once path (any activity after the question is a
 * reply) as the last guard.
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

import { instantMs } from './time.ts';

/** The key the episodes are kept under in the Warden's state file. */
export const DONE_CHECK_REF = 'warden:done-check';

/** How long a ferret must sit idle at its prompt before it is looked at. */
export const DONE_IDLE_MS = 5 * 60_000;

/**
 * How old Board's reading of a PR may be when the Warden trusts it as the PR's current head: Board rewrites it at once when
 * the PR changes and refreshes an unchanged one every ten minutes, so an older one means its watcher is not looking.
 */
export const DONE_PR_READ_MS = 15 * 60_000;

/**
 * How long before a ferret's idle turn began its report to its lead may have been delivered and still be the report of THAT
 * turn: a report from an earlier turn proves nothing of what the ferret did after it.
 */
export const DONE_REPORT_MS = 15 * 60_000;

/** How long a ferret has to answer "are you done?" before it is stopped. */
export const DONE_REPLY_MS = 10 * 60_000;

/** The most times one stop is tried for one episode; a further one is left to the owner. */
export const DONE_STOP_ATTEMPTS = 3;

/** The most questions, and the most stops, one look may make across the whole fleet. */
export const DONE_MAX_ASKS_PER_LOOK = 2;
export const DONE_MAX_STOPS_PER_LOOK = 2;

/** The one question. */
export const DONE_ASK_MESSAGE =
  'Are you done? If yes, run fy signal done "<result>"; if not, say what you are waiting on. If you are still waiting on a test run or job, reply "still working".';

/** What the rule reads of a task: its lane's category, its PRs and what Board last said of sending it back. */
export interface DoneTask {
  readonly id: string;
  /** The category of the lane it sits in; `undefined` when the lane is not known. */
  readonly category: 'backlog' | 'active' | 'review' | 'shipped' | 'verify' | 'closed' | undefined;
  readonly prs: readonly {
    readonly number: number;
    readonly state: 'unknown' | 'open' | 'closed' | 'merged';
    /** When it merged (ms); `undefined` when it has not, or GitHub did not say. */
    readonly mergedAtMs?: number | undefined;
    /** It is a draft; `undefined` when that is not known (an unknown is not "ready"). */
    readonly draft?: boolean | undefined;
    /** The repository (`owner/name`) and the branch the PR was opened from, as Board last read them: where GitHub is asked afresh. */
    readonly repo?: string | undefined;
    readonly branch?: string | undefined;
    /** When Board last read the PR from GitHub (ms); `undefined` when never or unreadable. */
    readonly polledAtMs?: number | undefined;
  }[];
  /** When a person or a ferret last sent the task back (ms); `undefined` when never. */
  readonly sentBackAtMs?: number | undefined;
  /** The project (board) the task is on: where a fresh read of its PR is made; `undefined` when not known. */
  readonly projectId?: string | undefined;
  /** A document is linked on the task. */
  readonly docLinked: boolean;
  /** Whether the lane and the history were read in full: an incomplete reading refuses. */
  readonly complete: boolean;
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
   * Its one open PR as GitHub says it NOW (a fresh read through Pulls, made with the facts and so again at the stop): the PR's
   * number, state, head commit and CI word; `undefined` when the task has not exactly one open PR, GitHub could not be asked
   * or did not name that PR.
   */
  readonly pull?:
    | {
        readonly number: number;
        readonly state: 'open' | 'closed' | 'merged';
        readonly headSha: string;
        readonly ci: string | undefined;
      }
    | undefined;
  /**
   * When it last sent its lead a message that Mailbox delivered (ms), read from the lead's own ledger; `undefined` when it has
   * no lead, sent none, or the ledger could not be read in full. Its own report is the only evidence that it finished.
   */
  readonly reportedAtMs?: number | undefined;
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
}

export type DoneVerdict = { readonly suspect: DoneSuspect } | { readonly refuse: string };

const refuse = (why: string): DoneVerdict => ({ refuse: why });

/** Whether a ferret has idled at its prompt long enough to be looked at; the cheap test made before anything is read of it. */
export const idleLongEnough = (idleSince: string | undefined, nowMs: number): boolean => {
  const since = idleSince === undefined ? undefined : instantMs(idleSince);
  return since !== undefined && nowMs - since >= DONE_IDLE_MS;
};

/**
 * Whether the ferret reported to its lead in the turn that just ended: a delivered message from it to its lead, accepted within
 * {@link DONE_REPORT_MS} before its idle turn began (a minute's clock skew allowed after). Silence is not a finished review: an
 * idle ferret with a test still pending, no declared wait and no reply has shown nothing.
 */
export function reportedLastTurn(ferret: Pick<DoneFerret, 'idleSince' | 'reportedAtMs'>): boolean {
  const idle = ferret.idleSince === undefined ? undefined : instantMs(ferret.idleSince);
  const sent = ferret.reportedAtMs;
  return idle !== undefined && sent !== undefined && sent <= idle + 60_000 && idle - sent <= DONE_REPORT_MS;
}

/**
 * A reviewer in Review with a document linked AND its report to its lead sent in its last turn (its verdict): its PR is open,
 * and its own checkout (if any) holds nothing unpushed.
 */
function reviewVerdict(task: DoneTask, ferret: Pick<DoneFerret, 'work' | 'idleSince' | 'reportedAtMs'>): DoneVerdict {
  const { work } = ferret;
  if (!reportedLastTurn(ferret))
    return refuse('nothing shows its review is in: it sent its lead no report in its last turn');
  if (task.prs.length === 0 || task.prs.some(pr => pr.state !== 'open'))
    return refuse('the PR it reviews is not provably open');
  if (work === 'unproven') return refuse('its own work is not pushed, or could not be read');
  return {
    suspect: { key: `${task.id}:review`, text: 'its review is in: its task is in Review with a document linked' },
  };
}

/** Whether a checkout's HEAD and a PR's head are the same commit (either may be an abbreviation of at least seven digits). */
const sameCommit = (a: string | undefined, b: string): boolean =>
  a !== undefined && a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a));

/**
 * A builder that waits for its PR to be merged (Case 2): it REPORTED to its lead in its last turn; its one open PR is not a
 * draft (as Board last read it), GitHub says NOW that the PR is that one, open, with passing checks at its head, its checkout
 * is on that very commit with nothing unpushed, and its task is in Review. The head GitHub names is in the key, and the facts are
 * read again at the stop, so a push by anybody after the question is another fact and no stop follows the old one. A reviewer's
 * open PR is the one it reviews: never its own work.
 */
function waitingVerdict(
  task: DoneTask,
  open: DoneTask['prs'],
  ferret: Pick<DoneFerret, 'reviewer' | 'work' | 'workHead' | 'pull' | 'idleSince' | 'reportedAtMs'>,
  nowMs: number,
): DoneVerdict {
  const [pr] = open;
  if (ferret.reviewer || pr === undefined || open.length !== 1) return refuse('its task has an open PR');
  if (task.category !== 'review') return refuse('its task is not in Review');
  if (!reportedLastTurn(ferret))
    return refuse('nothing shows its work is finished: it sent its lead no report in its last turn');
  if (pr.draft !== false) return refuse('its PR is a draft, or whether it is one is not known');
  if (pr.polledAtMs === undefined || nowMs - pr.polledAtMs > DONE_PR_READ_MS)
    return refuse('Board’s reading of its PR is not recent');
  const { pull } = ferret;
  if (pull === undefined || pull.number !== pr.number || pull.state !== 'open')
    return refuse('GitHub did not say, just now, that its PR is open');
  if (pull.ci !== 'passing') return refuse('GitHub does not say its PR’s checks pass at its head');
  const head = pull.headSha;
  if (ferret.work !== 'pushed' || !sameCommit(ferret.workHead, head))
    return refuse('its work is not pushed, or its checkout is not on the commit GitHub names as its PR’s head');
  return {
    suspect: {
      key: `${task.id}:ready:${pr.number}:${head}`,
      text: `its PR #${pr.number} is ready and waits for its merge`,
    },
  };
}

/** What the task shows, as a suspect, or why it shows nothing. */
function taskVerdict(
  task: DoneTask,
  ferret: Pick<DoneFerret, 'reviewer' | 'work' | 'workHead' | 'pull' | 'idleSince' | 'reportedAtMs'>,
  nowMs: number,
): DoneVerdict {
  const { reviewer } = ferret;
  if (!task.complete || task.category === undefined)
    return refuse('its task’s lane or history could not be read in full');
  // A reviewer's review is linked while the PR it reviews is still open: that PR is not its own work.
  if (reviewer && task.category === 'review' && task.docLinked) return reviewVerdict(task, ferret);
  // A PR of unknown state, or a closed one whose state cannot be proved current.
  if (task.prs.some(pr => pr.state === 'unknown')) return refuse('a PR of its task is of unknown state');
  if (task.prs.some(pr => pr.state === 'closed'))
    return refuse('a PR of its task is closed and cannot be proved still closed');
  const open = task.prs.filter(pr => pr.state === 'open');
  if (open.length > 0) return waitingVerdict(task, open, ferret, nowMs);
  // Board's own rule (`mergedBefore`): a merge at or before the last send-back is spent.
  const current = task.prs
    .filter(pr => pr.state === 'merged' && pr.mergedAtMs !== undefined)
    .filter(pr => task.sentBackAtMs === undefined || (pr.mergedAtMs ?? 0) > task.sentBackAtMs)
    .sort((a, b) => (b.mergedAtMs ?? 0) - (a.mergedAtMs ?? 0))[0];
  if (current !== undefined)
    return { suspect: { key: `${task.id}:pr:${current.number}`, text: `its PR #${current.number} is merged` } };
  if (task.category === 'closed') return { suspect: { key: `${task.id}:closed`, text: 'its task is closed' } };
  return refuse('its task is still open');
}

/** Whether this ferret looks done, or why it must be left alone. */
export function doneVerdict(ferret: DoneFerret, nowMs: number): DoneVerdict {
  if (ferret.state !== 'idle') return refuse('it is not idle at its prompt');
  if (ferret.mode !== 'auto') return refuse('it is an interactive ferret');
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
  return taskVerdict(ferret.task, ferret, nowMs);
}

// ── the durable episode ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * Where an episode stands:
 *
 *   asking     the question is about to be typed: a crash here is read as answered (never a second question, never a stop)
 *   asked      the question was DELIVERED at `at`; no reply by `at + DONE_REPLY_MS` → stop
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
};

/**
 * The memory as stored. A row that does not read is KEPT as `answered`, never dropped: forgetting it would let the ferret be
 * asked again.
 */
export function decodeMemory(raw: Readonly<Record<string, readonly string[]>>): DoneMemory {
  const memory: Record<string, DoneEpisode> = {};
  for (const [sessionId, row] of Object.entries(raw)) {
    const [launch, handle, key, phase, idleAt, at, attempts, text] = Array.isArray(row) ? row : [];
    const phaseRead = PHASES.find(each => each === phase);
    const readable =
      typeof launch === 'string' &&
      typeof handle === 'string' &&
      typeof key === 'string' &&
      phaseRead !== undefined &&
      Number.isFinite(Number(idleAt)) &&
      Number.isFinite(Number(at)) &&
      Number.isFinite(Number(attempts)) &&
      typeof text === 'string';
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
export const doneStopReason = (episode: Pick<DoneEpisode, 'text'>): string =>
  `done: ${episode.text}, no reply in ${DONE_REPLY_MS / 60_000} min`;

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
      if (nowMs - episode.at < DONE_REPLY_MS || !may.stop) return { do: 'none' };
      if (episode.attempts >= DONE_STOP_ATTEMPTS)
        return { do: 'keep', episode: { ...episode, phase: 'answered', at: nowMs } };
      const verdict = doneVerdict(ferret, nowMs);
      return 'suspect' in verdict && verdict.suspect.key === episode.key
        ? { do: 'stop', episode: { ...episode, phase: 'stopping' } }
        : { do: 'none' };
    }
  }
}
