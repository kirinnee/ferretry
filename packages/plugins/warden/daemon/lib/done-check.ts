/**
 * THE DONE CHECK (Warden › Lifecycle, cases 5 and 6): a ferret that finished and never said so, and a reviewer that
 * idles after its review is in.
 *
 * ═══ WHAT IT DOES ═══
 *
 *   case 5  a ferret idles at its prompt AND its task's PR is merged (or its task is closed) → asked once "are you done?";
 *           no reply in 10 minutes → stopped (a normal stop: its session and work folder stay as they are) and its lead
 *           is told once.
 *   case 6  a reviewer idles at its prompt AND its task is in Review with the review linked → stopped, no question, and
 *           its lead is told "the review from <name> is in".
 *
 * ═══ WHEN IT DOES NOTHING (every one is a test) ═══
 *
 * A ferret the owner started (interactive), one that declared a wait or long work, one that said it is done (it is already
 * stopped), one with a live helper under it, one with an unread or queued message, one whose screen anybody holds, one
 * whose task still has an open PR (case 5), and any ferret whose facts cannot be read. A fact that cannot be read is a
 * refusal, never a pass.
 *
 * ═══ ONE QUESTION, EVER, PER EPISODE ═══
 *
 * An episode is one ferret on one launch for one task fact. It is a durable record written BEFORE each step, so a restart
 * never asks twice and never stops a ferret that was not given the chance to answer: a record found mid-question is
 * read as answered. ANY activity (the idle turn changed) is a reply: the episode is closed as `answered` and the ferret is
 * never asked or stopped for that fact again on this launch.
 *
 * Pure: the ferret's facts and the memory arrive through the arguments; `done-check-service.ts` does the reading and acting.
 */

import { instantMs } from './time.ts';

/** The key the episodes are kept under in the Warden's state file. */
export const DONE_CHECK_REF = 'warden:done-check';

/** How long a ferret must sit idle at its prompt before it is looked at. */
export const DONE_IDLE_MS = 5 * 60_000;

/** How long a ferret has to answer "are you done?" before it is stopped. */
export const DONE_REPLY_MS = 10 * 60_000;

/** The most times one stop is tried for one episode; a further one is left to the owner. */
export const DONE_STOP_ATTEMPTS = 2;

/** The one question. */
export const DONE_ASK_MESSAGE =
  'Are you done? If yes, run fy signal done "<result>"; if not, say what you are waiting on.';

/** What the rule reads of a task: its lane's category, its PRs' states and whether a review is linked. */
export interface DoneTask {
  readonly id: string;
  /** The category of the lane it sits in; `undefined` when the lane is not known. */
  readonly category: 'backlog' | 'active' | 'review' | 'shipped' | 'verify' | 'closed' | undefined;
  readonly prs: readonly { readonly number: number; readonly state: 'unknown' | 'open' | 'closed' | 'merged' }[];
  /** A review is linked on the task (a doc link): what makes a Review-lane task a finished review. */
  readonly reviewLinked: boolean;
}

/** Everything the rule reads of one ferret, as data. */
export interface DoneFerret {
  readonly sessionId: string;
  readonly name: string;
  /** The launch it is on (`L<n>`): an episode belongs to one launch. */
  readonly launch: string;
  readonly state: 'starting' | 'working' | 'idle' | 'stopped';
  readonly mode: 'auto' | 'interactive';
  /** Started for a review (`purpose: review`). */
  readonly reviewer: boolean;
  readonly waiting: boolean;
  /** When declared long work ends, as declared. */
  readonly workingUntil?: string;
  /** It said `signal done`. */
  readonly finished: boolean;
  /** When its turn ended and it sat at its prompt; `undefined` when it is not at its prompt (working, or a question is open). */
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
  readonly kind: 'done' | 'review';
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
  if (!idleLongEnough(ferret.idleSince, nowMs)) return refuse('it has not idled long enough');
  if (ferret.liveHelpers > 0) return refuse('it leads a live helper');
  if (ferret.pending !== 'none') return refuse('a message to it is unread or queued, or could not be read');
  if (ferret.held !== undefined) return refuse(ferret.held);
  const task = ferret.task;
  if (task === undefined) return refuse('it has no task that could be read');
  if (ferret.reviewer && task.category === 'review' && task.reviewLinked)
    return {
      suspect: { kind: 'review', key: `${task.id}:review`, text: 'its task is in Review with the review linked' },
    };
  // Case 5: a PR that is open, or whose state is not known, means the task is still being worked on.
  if (task.prs.some(pr => pr.state === 'open' || pr.state === 'unknown')) return refuse('its task has an open PR');
  const merged = task.prs.find(pr => pr.state === 'merged');
  if (merged !== undefined)
    return {
      suspect: { kind: 'done', key: `${task.id}:pr:${merged.number}`, text: `its PR #${merged.number} is merged` },
    };
  if (task.category === 'closed')
    return { suspect: { kind: 'done', key: `${task.id}:closed`, text: 'its task is closed' } };
  return refuse('its task is still open');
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
  readonly kind: 'done' | 'review';
  readonly launch: string;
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
  episode.kind,
  episode.launch,
  episode.key,
  episode.phase,
  String(episode.idleAt),
  String(episode.at),
  String(episode.attempts),
  episode.text,
];

/**
 * The memory as stored. A row that does not read is KEPT as `answered`, never dropped: forgetting it would let the ferret be
 * asked again.
 */
export function decodeMemory(raw: Readonly<Record<string, readonly string[]>>): DoneMemory {
  const memory: Record<string, DoneEpisode> = {};
  for (const [sessionId, row] of Object.entries(raw)) {
    const [kind, launch, key, phase, idleAt, at, attempts, text] = Array.isArray(row) ? row : [];
    const phaseRead = PHASES.find(each => each === phase);
    const readable =
      (kind === 'done' || kind === 'review') &&
      typeof launch === 'string' &&
      typeof key === 'string' &&
      phaseRead !== undefined &&
      Number.isFinite(Number(idleAt)) &&
      Number.isFinite(Number(at)) &&
      Number.isFinite(Number(attempts)) &&
      typeof text === 'string';
    memory[sessionId] = readable
      ? {
          kind,
          launch,
          key,
          phase: phaseRead,
          idleAt: Number(idleAt),
          at: Number(at),
          attempts: Number(attempts),
          text,
        }
      : { kind: 'done', launch: '', key: '', phase: 'answered', idleAt: 0, at: 0, attempts: 0, text: '' };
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
  | { readonly do: 'tell'; readonly episode: DoneEpisode };

/** The reason a stop is recorded with. */
export const doneStopReason = (episode: Pick<DoneEpisode, 'kind' | 'text'>): string =>
  episode.kind === 'review'
    ? `done: review in (${episode.text}), idle`
    : `done: ${episode.text}, no reply in ${DONE_REPLY_MS / 60_000} min`;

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
  if (!('suspect' in verdict)) return { do: 'none' };
  const idleAt = instantMs(ferret.idleSince ?? '') ?? nowMs;
  const { suspect } = verdict;
  const begun: DoneEpisode = {
    kind: suspect.kind,
    launch: ferret.launch,
    key: suspect.key,
    phase: suspect.kind === 'review' ? 'stopping' : 'asking',
    idleAt,
    at: nowMs,
    attempts: 0,
    text: suspect.text,
  };
  if (suspect.kind === 'review') return may.stop ? { do: 'stop', episode: begun } : { do: 'none' };
  // The question is asked only where the stop that follows it is allowed: never a question the Warden may not follow up.
  return may.ask && may.stop ? { do: 'ask', episode: begun } : { do: 'none' };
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
    return episode.phase === 'stopped' || episode.phase === 'stopping'
      ? { do: 'tell', episode: { ...episode, phase: 'stopped' } }
      : { do: 'forget' };
  }
  // Another launch is another ferret's: nothing said or counted before it carries over.
  if (ferret.launch !== episode.launch) return { do: 'forget' };
  switch (episode.phase) {
    case 'stopped':
      // Still live on the same launch: the stop has not shown yet, and the lead is owed its word either way.
      return { do: 'tell', episode };
    case 'told':
      // Still live on the same launch: the stop lags or was undone. Nothing is asked or stopped again for this launch.
      return { do: 'none' };
    case 'answered':
      return { do: 'none' };
    case 'asking':
      // A crash between the record and the receipt: whether it was typed is unknown, so it is never typed again nor followed by a stop.
      return { do: 'keep', episode: { ...episode, phase: 'answered', at: nowMs } };
    case 'stopping':
      // The stop was intended and the ferret is still live: a question already asked is stood on again; a review starts over.
      return episode.kind === 'review'
        ? { do: 'forget' }
        : { do: 'keep', episode: { ...episode, phase: 'asked', attempts: episode.attempts + 1 } };
    case 'asked': {
      const idleAt = ferret.idleSince === undefined ? undefined : instantMs(ferret.idleSince);
      // Any activity since the question (a turn began, so the idle turn is another) is a reply.
      if (idleAt !== episode.idleAt) return { do: 'keep', episode: { ...episode, phase: 'answered', at: nowMs } };
      if (nowMs - episode.at < DONE_REPLY_MS || !may.stop) return { do: 'none' };
      if (episode.attempts >= DONE_STOP_ATTEMPTS)
        return { do: 'keep', episode: { ...episode, phase: 'answered', at: nowMs } };
      return 'suspect' in doneVerdict(ferret, nowMs)
        ? { do: 'stop', episode: { ...episode, phase: 'stopping' } }
        : { do: 'none' };
    }
  }
}
