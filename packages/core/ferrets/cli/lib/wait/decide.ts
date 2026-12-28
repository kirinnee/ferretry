import { type FerretSummary, type FyEvent, isOpenWait } from '../../../contract/index.ts';

/**
 * What `fy wait` decides on every poll, as a pure function of the ferret's summary (today's `reads/wait.ts`, over
 * Ferrets' four states).
 *
 * A wait must be able to fail, and its outcomes are distinct: "the work finished", "the ferret ended without finishing",
 * and "I gave up" are three different things to a script. A ferret that ended without saying `signal done` is
 * `ended`, never a success. An idle ferret is between turns, not finished: a lead waiting on a helper must not return
 * early, so an idle ferret, declared wait or not, keeps the wait going until it settles, ends or the caller's deadline.
 * What does end the wait early is a ferret that asks for a person (`signal help`): idle is a ferret between turns, a
 * request is one that cannot go on without an answer.
 */

/** The journal event a ferret's `signal help` leaves, and the one a wait looks for. */
const HELP_EVENT = 'interaction.help';

/** What a help event asks, in the ferret's own words (its `reason`, or the question it also journals). */
export function helpRequest(events: readonly FyEvent[]): string | undefined {
  const asked = events.filter(event => event.type === HELP_EVENT).at(-1);
  if (asked === undefined) return undefined;
  const data = asked.data as { reason?: unknown; message?: unknown } | null | undefined;
  const words = [data?.reason, data?.message].find((word): word is string => typeof word === 'string' && word !== '');
  return words ?? 'the ferret asked for help';
}

/**
 * THE GAP BETWEEN STOPPED AND FINISHED. A `signal done` stops the ferret first (its cause is written `completed`) and saves
 * `finishedAt` a moment later, so a poll that lands between the two sees a stop with no finishedAt, which reads as a ferret that
 * ended without saying it was done. A stop whose own cause says `completed` is the done still being written: the wait looks
 * again soon, silently, for at most `GAP_BOUND_MS` from the first such look, and never past the caller's own deadline. A stop
 * with any other cause, or none, is not that, and answers at once.
 */
export const GAP_BOUND_MS = 15_000;
/** How soon the wait looks again while it is in the gap. */
export const GAP_LOOK_MS = 300;

/**
 * A DAEMON AWAY AFTER THE FERRET WAS READ. A wait that has read its ferret at least once goes on looking while the
 * daemon is away (a restart), for at most this long from the first look that failed, and never past the caller's own
 * deadline. A look that answers ends the away and the wait goes on as if nothing had happened. A wait whose first read
 * fails has seen nothing to wait for and is not given this time.
 */
export const AWAY_BOUND_MS = 180_000;

/** Whether the ferret is in the gap: stopped by its own done, whose finishedAt is not saved yet. */
export const doneBeingWritten = (ferret: FerretSummary): boolean =>
  ferret.state === 'stopped' && ferret.finishedAt === undefined && ferret.cause?.kind === 'completed';

/** Everything a poll knows. */
export interface WaitObservation {
  readonly ferret: FerretSummary;
  /** The deliverable gate, when one was named: whether the file exists as of this poll. */
  readonly marker?: { readonly path: string; readonly present: boolean };
  /** Whether the caller's own deadline has passed. */
  readonly expired: boolean;
  /** Whether the wait has already looked at the gap for `GAP_BOUND_MS`: after that a gap is a stop that never said done. */
  readonly gapOver?: boolean;
  /** What the ferret asked of a person since this wait began (`signal help`), when it did. */
  readonly request?: string;
}

export type WaitOutcome =
  /** The ferret said done, or the deliverable the caller named appeared. */
  | { readonly kind: 'settled'; readonly reason: 'completed' | 'marker' }
  /** The ferret ended without finishing, or ended without ever producing the deliverable. */
  | { readonly kind: 'ended'; readonly state: string; readonly marker?: string }
  /** The ferret asked for a person and cannot go on without an answer. */
  | { readonly kind: 'needs-human'; readonly state: string; readonly request: string }
  /** A helper's turn ended without `signal done` (the daemon's one judge, asked once and answered by a second end). Not stopped. */
  | { readonly kind: 'over'; readonly name: string; readonly lastWords?: string }
  /** The caller's deadline passed while the ferret was still going. */
  | { readonly kind: 'timed-out'; readonly state?: string }
  /** The daemon connection failed, independently of what state the ferret may be in. */
  | {
      readonly kind: 'daemon-unavailable';
      readonly failure: 'unavailable' | 'unresponsive';
      readonly detail: string;
      /**
       * Present when the wait HAD read the ferret and then lost the machine for longer than it waits, or met another
       * build of it: the wait does not know the ferret to be finished, and says how to wait again.
       */
      readonly restarted?: { readonly reference: string; readonly again: string; readonly marker?: string };
    }
  /** Nothing decided yet. `note` is said ONCE per wait, on stderr, so a long block is never silent. */
  | { readonly kind: 'keep-waiting'; readonly note?: string };

export type EndedWait = Exclude<WaitOutcome, { kind: 'keep-waiting' }>;

/** The exit code each ended wait reports. */
export function waitExitCode(outcome: EndedWait): number {
  switch (outcome.kind) {
    case 'settled':
      return 0;
    case 'ended':
      return 1;
    // v4's code for a ferret that needs a person: a script branches on it to answer, not to retry.
    case 'needs-human':
      return 3;
    // The helper's turn is over and it never said done: a lead decides (`fy send`, `fy stop`), a script does not retry.
    case 'over':
      return 4;
    // What timeout(1) uses.
    case 'timed-out':
      return 124;
    // EX_UNAVAILABLE: losing the daemon is not a ferret that ended unsuccessfully.
    case 'daemon-unavailable':
      return 69;
  }
}

/** Notes already said during this wait, so an advisory is never repeated on every poll. */
export interface WaitNotices {
  readonly missingMarker: boolean;
  readonly declaredWait: boolean;
  readonly idle: boolean;
}

const declaredWaitNote = (ferret: FerretSummary): string => {
  const wait = ferret.waiting;
  // Still `starting` with a wait: it is in the machine's start line, not parked by anything it declared.
  if (ferret.state === 'starting' && wait?.condition !== undefined)
    return `the ferret is in line (${wait.condition}); this keeps waiting until it starts and finishes`;
  // A helper's wait that names nothing ends this one: said beforehand, so the end does not come as a surprise.
  if (wait !== undefined && ferret.parent !== undefined && ferret.mode === 'auto' && isOpenWait(wait, ferret.parent))
    return 'the ferret waits and does not say for what; unless something of its own still runs, this ends in some seconds with its last words';
  const on = wait?.condition === undefined ? '' : ` on ${wait.condition}`;
  const until = wait?.until === undefined ? ' (open-ended)' : ` until ${wait.until}`;
  return `the ferret declared a wait${on}${until}; the daemon will wake it, so this keeps waiting`;
};

/**
 * The decision for one poll, and the notices that decision consumed.
 *
 * The MARKER branch is the outer one. When a deliverable is named it is the ground truth: a finished ferret without the
 * file keeps waiting (bounded by the caller's deadline), because saying done is a claim and the file is evidence. Only
 * a ferret that ended without finishing — and therefore can never produce it — turns that into a failure.
 */
export function decideWait(
  observation: WaitObservation,
  notices: WaitNotices,
): { readonly outcome: WaitOutcome; readonly notices: WaitNotices } {
  const { ferret, marker, expired, request } = observation;
  const closing = doneBeingWritten(ferret) && observation.gapOver !== true;
  const { state } = ferret;
  const finished = state === 'stopped' && ferret.finishedAt !== undefined;
  const died = state === 'stopped' && !finished;
  const idle = state === 'idle';
  const declared = ferret.waiting !== undefined;
  const keep = (note?: string, used: Partial<WaitNotices> = {}) => ({
    outcome: { kind: 'keep-waiting' as const, ...(note === undefined ? {} : { note }) },
    notices: { ...notices, ...used },
  });
  const declaredNote = () => {
    if (declared && !notices.declaredWait) return keep(declaredWaitNote(ferret), { declaredWait: true });
    if (idle && !declared && !notices.idle)
      return keep('the ferret is idle between turns; this keeps waiting for it to finish', { idle: true });
    return keep();
  };

  if (marker !== undefined) {
    if (marker.present) return { outcome: { kind: 'settled', reason: 'marker' }, notices };
    if (closing) return expired ? { outcome: { kind: 'timed-out', state }, notices } : keep();
    if (died) return { outcome: { kind: 'ended', state, marker: marker.path }, notices };
    if (request !== undefined) return { outcome: { kind: 'needs-human', state, request }, notices };
    if (expired) return { outcome: { kind: 'timed-out', state }, notices };
    if (finished && !notices.missingMarker)
      return keep(`the ferret finished but ${marker.path} is not there yet; still waiting for it`, {
        missingMarker: true,
      });
    return declaredNote();
  }

  if (finished) return { outcome: { kind: 'settled', reason: 'completed' }, notices };
  if (closing) return expired ? { outcome: { kind: 'timed-out', state }, notices } : keep();
  if (died) return { outcome: { kind: 'ended', state }, notices };
  if (request !== undefined) return { outcome: { kind: 'needs-human', state, request }, notices };
  if (expired) return { outcome: { kind: 'timed-out', state }, notices };
  return declaredNote();
}

/** How an ended wait is explained on stderr; the caller prefixes the command name. */
export function renderWaitOutcome(outcome: EndedWait): string | undefined {
  switch (outcome.kind) {
    case 'settled':
      return undefined;
    case 'ended':
      return outcome.marker === undefined
        ? `the ferret ended as ${outcome.state} without saying it was done`
        : `the ferret is ${outcome.state} and ${outcome.marker} never appeared`;
    case 'needs-human':
      return `the ferret is asking for a person: ${outcome.request}`;
    case 'over':
      return `${outcome.name}’s turn ended without done.${outcome.lastWords === undefined ? '' : ` Its last words: ${outcome.lastWords}`}`;
    case 'timed-out':
      return outcome.state === undefined
        ? 'timed out before the daemon returned a ferret'
        : `gave up while the ferret was still ${outcome.state}`;
    case 'daemon-unavailable':
      return outcome.restarted === undefined
        ? `the daemon became ${outcome.failure}: ${outcome.detail}`
        : `the machine was restarted; this wait does not know ${
            outcome.restarted.marker === undefined
              ? `${outcome.restarted.reference} to be finished`
              : `${outcome.restarted.marker} to be there`
          }; wait again: ${outcome.restarted.again}`;
  }
}
