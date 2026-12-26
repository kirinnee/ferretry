/**
 * Scores one call against its ground truth. Pure: a `CallResult` (what the machine said about each turn) and the scenario's
 * segments (who really spoke when) go in; the gate's counts come out. A turn is matched to a segment by units (40 ms): the
 * machine says the unit each turn began in, the scenario knows the unit each person's speech began and ended in.
 */
import type { CallResult, TurnRecord } from './call-run.ts';
import type { Segment } from './scenario.ts';
import { median, percentile } from './stats.ts';

export const UNITS_PER_S = 25;
/** A turn that ended (the outcome arrived) this many units after the speech stopped: the turn-end pause (0.5 s) rounded up. */
const PAUSE_UNITS = 13;
/** A turn counts as containing a voice when that voice speaks for at least this long inside it. */
const SHARE_MIN_S = 0.4;

const LOCK_DROP_CODES: readonly string[] = ['other_speaker', 'speaker_unsure'];

type Fate =
  /** The turn was sent as the person's. */
  | 'sent'
  /** The lock dropped it as another voice (`other_speaker`). */
  | 'dropped-other'
  /** The lock dropped it as too short to judge (`speaker_unsure`). */
  | 'dropped-unsure'
  /** The turn ended without a send for a reason that is not the lock's (no words, phone silent, ...). */
  | 'not-sent'
  /** No turn covered the speech at all: the engine did not hear it as speech. */
  | 'no-turn';

export interface SegmentFate {
  readonly segment: Segment;
  readonly fate: Fate;
  readonly code: string | undefined;
  readonly turn: number | undefined;
  /** The segment's index among the owner's utterances after the lock had learned (scored). */
  readonly afterLock: boolean;
  /** Which voices spoke in the turn that carried it (a merged turn has more than one). */
  readonly turnKinds: readonly string[];
  /** ms from the speech's end to the send, for a sent turn that holds only this voice. */
  readonly latencyMs: number | undefined;
}

const startUnit = (segment: Segment): number => Math.floor(segment.startS * UNITS_PER_S);
const endUnit = (segment: Segment): number => Math.ceil(segment.endS * UNITS_PER_S);

/** The first unit the lock said `locked` in (the voiceprint learned), or Infinity when it never did (lock off, or never learned). */
const lockedUnit = (call: CallResult): number =>
  call.lockTimeline.find(entry => entry.lock === 'locked')?.unit ?? Infinity;

/** How long (seconds) each voice speaks inside the unit range. */
export function coverage(
  segments: readonly Segment[],
  fromUnit: number,
  toUnit: number,
): Record<'owner' | 'other' | 'tv', number> {
  const out = { owner: 0, other: 0, tv: 0 };
  for (const segment of segments) {
    const overlap = Math.min(toUnit, endUnit(segment)) - Math.max(fromUnit, startUnit(segment));
    if (overlap > 0) out[segment.kind] += overlap / UNITS_PER_S;
  }
  return out;
}

/**
 * Turn `turn`'s audio, as units: from the unit its speech began in to the unit the NEXT turn's speech began in (turns are
 * sequential in the audio, though a turn's outcome can arrive after the next turn has begun), or for the last turn to where its
 * outcome arrived less the end-of-turn pause. `undefined` when the machine never said where it began.
 */
export function spanOf(call: CallResult, turn: TurnRecord): [number, number] | undefined {
  if (turn.beganUnit === undefined) return undefined;
  const next = call.turns.find(
    each => each.turn > turn.turn && each.beganUnit !== undefined && each.beganUnit > (turn.beganUnit as number),
  );
  const end =
    next?.beganUnit ?? Math.max(turn.beganUnit + 1, (turn.outcomeUnit ?? turn.beganUnit + PAUSE_UNITS) - PAUSE_UNITS);
  return [turn.beganUnit, end];
}

/** The turn that carried `segment`: the one with the most overlap on its span. */
function turnOfSegment(call: CallResult, segment: Segment): TurnRecord | undefined {
  let best: { turn: TurnRecord; overlap: number } | undefined;
  for (const turn of call.turns) {
    const span = spanOf(call, turn);
    if (span === undefined || turn.outcome === undefined) continue;
    const overlap = Math.min(span[1], endUnit(segment)) - Math.max(span[0], startUnit(segment));
    if (overlap > 0 && (best === undefined || overlap > best.overlap)) best = { turn, overlap };
  }
  return best?.turn;
}

export function fateOf(call: CallResult, segment: Segment): SegmentFate {
  const locked = lockedUnit(call);
  const afterLock = startUnit(segment) >= locked;
  const turn = turnOfSegment(call, segment);
  if (turn === undefined)
    return {
      segment,
      fate: 'no-turn',
      code: undefined,
      turn: undefined,
      afterLock,
      turnKinds: [],
      latencyMs: undefined,
    };
  const span = spanOf(call, turn) as [number, number];
  const cover = coverage(call.scenario.segments, span[0], span[1]);
  const turnKinds = (Object.keys(cover) as (keyof typeof cover)[]).filter(kind => cover[kind] >= SHARE_MIN_S);
  const fate: Fate =
    turn.outcome === 'sent'
      ? 'sent'
      : turn.code === 'other_speaker'
        ? 'dropped-other'
        : turn.code === 'speaker_unsure'
          ? 'dropped-unsure'
          : 'not-sent';
  const sentAt = call.sent.find(item => item.sendId === turn.sendId)?.at;
  const latencyMs =
    fate === 'sent' && sentAt !== undefined && turnKinds.length === 1
      ? sentAt - (call.unitWall === undefined ? call.startAt + segment.endS * 1000 : call.unitWall(endUnit(segment)))
      : undefined;
  return { segment, fate, code: turn.code, turn: turn.turn, afterLock, turnKinds, latencyMs };
}

export interface Tally {
  readonly n: number;
  readonly sent: number;
  readonly droppedOther: number;
  readonly droppedUnsure: number;
  readonly notSent: number;
  readonly noTurn: number;
}

export const tally = (fates: readonly SegmentFate[]): Tally => ({
  n: fates.length,
  sent: fates.filter(item => item.fate === 'sent').length,
  droppedOther: fates.filter(item => item.fate === 'dropped-other').length,
  droppedUnsure: fates.filter(item => item.fate === 'dropped-unsure').length,
  notSent: fates.filter(item => item.fate === 'not-sent').length,
  noTurn: fates.filter(item => item.fate === 'no-turn').length,
});

/** Everything the gate reports about ONE call. */
export interface CallScore {
  readonly label: string;
  readonly owner: string;
  /** Owner utterances of 1 s and more after the voiceprint was learned (the number the < 2% target is about). */
  readonly ownerLong: Tally;
  /** The owner's utterances under 1 s after it was learned. */
  readonly ownerShort: Tally;
  /** The owner's utterances before the lock said `locked` (learning: the opening and any that followed). */
  readonly ownerLearning: Tally;
  /** The second person. */
  readonly other: Tally;
  /** Turns that carried TV speech: how each ended. A TV turn SENT is the failure; a mixed turn is owner + TV. */
  readonly tvTurns: {
    readonly n: number;
    readonly sent: number;
    readonly mixedSent: number;
    readonly dropped: number;
    readonly notSent: number;
  };
  /** Distinct questions the machine asked. */
  readonly asks: number;
  readonly lockedAtS: number | undefined;
  /** Latencies (ms, speech end to send) of owner turns that were sent and hold only the owner. */
  readonly latenciesMs: readonly number[];
  readonly errors: readonly string[];
}

export function scoreCall(call: CallResult): CallScore {
  const fates = call.scenario.segments.filter(segment => segment.kind !== 'tv').map(segment => fateOf(call, segment));
  const owner = fates.filter(item => item.segment.kind === 'owner');
  const longs = (item: SegmentFate): boolean => item.segment.endS - item.segment.startS >= 1;
  const scored = owner.filter(item => item.afterLock && item.segment.role !== 'enrol');
  // TV turns: every turn that carried TV speech, judged by who spoke most inside it.
  let tvTurns = 0;
  let tvSent = 0;
  let mixedSent = 0;
  let tvDropped = 0;
  let tvNotSent = 0;
  for (const turn of call.turns) {
    const span = spanOf(call, turn);
    if (span === undefined || turn.outcome === undefined) continue;
    const cover = coverage(call.scenario.segments, span[0], span[1]);
    if (cover.tv < SHARE_MIN_S) continue;
    tvTurns += 1;
    // A TV turn sent is one with no owner speech in it at all; a turn with the owner's words in it is the owner's (what leaked into it is
    // measured separately, from the words: `leaks` in cells.ts).
    const tvDominant = cover.owner < SHARE_MIN_S && cover.other < SHARE_MIN_S;
    if (turn.outcome === 'sent') {
      if (tvDominant) tvSent += 1;
      else mixedSent += 1;
    } else if (turn.code !== undefined && LOCK_DROP_CODES.includes(turn.code)) tvDropped += 1;
    else tvNotSent += 1;
  }
  const lockedAt = lockedUnit(call);
  return {
    label: call.label,
    owner: call.scenario.owner,
    ownerLong: tally(scored.filter(longs)),
    ownerShort: tally(scored.filter(item => !longs(item))),
    ownerLearning: tally(owner.filter(item => !item.afterLock || item.segment.role === 'enrol')),
    other: tally(fates.filter(item => item.segment.kind === 'other')),
    tvTurns: { n: tvTurns, sent: tvSent, mixedSent, dropped: tvDropped, notSent: tvNotSent },
    asks: call.asks.length,
    lockedAtS: Number.isFinite(lockedAt) ? lockedAt / UNITS_PER_S : undefined,
    latenciesMs: owner.flatMap(item => (item.latencyMs === undefined ? [] : [item.latencyMs])),
    errors: call.errors,
  };
}

/** Sums tallies over calls. */
export const addTallies = (items: readonly Tally[]): Tally =>
  items.reduce<Tally>(
    (sum, item) => ({
      n: sum.n + item.n,
      sent: sum.sent + item.sent,
      droppedOther: sum.droppedOther + item.droppedOther,
      droppedUnsure: sum.droppedUnsure + item.droppedUnsure,
      notSent: sum.notSent + item.notSent,
      noTurn: sum.noTurn + item.noTurn,
    }),
    { n: 0, sent: 0, droppedOther: 0, droppedUnsure: 0, notSent: 0, noTurn: 0 },
  );

/** The owner's turns the lock wrongly dropped: `other_speaker` plus `speaker_unsure`, over those the lock heard as a turn. */
export const wronglyDropped = (item: Tally): { count: number; of: number; share: number } => {
  const of = item.n - item.noTurn - item.notSent;
  const count = item.droppedOther + item.droppedUnsure;
  return { count, of, share: of === 0 ? Number.NaN : count / of };
};

/** The other voice wrongly accepted: sent / heard as a turn. */
export const wronglyAccepted = (item: Tally): { count: number; of: number; share: number } => {
  const of = item.n - item.noTurn - item.notSent;
  return { count: item.sent, of, share: of === 0 ? Number.NaN : item.sent / of };
};

export const latencySummary = (values: readonly number[]): { n: number; median: number; p95: number } => ({
  n: values.length,
  median: median(values),
  p95: percentile(values, 0.95),
});

/** One row per turn: where it ran, who spoke inside it (seconds), and what the machine did with it. For reading a call turn by turn. */
export interface TurnDetail {
  readonly turn: number;
  readonly fromS: number;
  readonly toS: number;
  readonly owner: number;
  readonly other: number;
  readonly tv: number;
  readonly outcome: string;
  readonly code: string | undefined;
  readonly early: string | undefined;
  readonly final: string | undefined;
  /** The machine's line for the turn: best window score, windows, `other` windows, stage 2's score. */
  readonly best?: number;
  readonly windows?: number;
  readonly otherWindows?: number;
  readonly stage?: number;
}

export function turnDetails(call: CallResult): TurnDetail[] {
  return call.turns.flatMap(turn => {
    const span = spanOf(call, turn);
    if (span === undefined || turn.outcome === undefined) return [];
    const cover = coverage(call.scenario.segments, span[0], span[1]);
    return [
      {
        turn: turn.turn,
        fromS: span[0] / UNITS_PER_S,
        toS: span[1] / UNITS_PER_S,
        owner: cover.owner,
        other: cover.other,
        tv: cover.tv,
        outcome: turn.outcome,
        code: turn.code,
        early: turn.earlyVerdict,
        final: turn.finalVerdict,
        ...(typeof call.judged[turn.turn]?.score === 'number' ? { best: call.judged[turn.turn]?.score as number } : {}),
        ...(typeof call.judged[turn.turn]?.windows === 'number'
          ? { windows: call.judged[turn.turn]?.windows as number }
          : {}),
        ...(typeof call.judged[turn.turn]?.other === 'number'
          ? { otherWindows: call.judged[turn.turn]?.other as number }
          : {}),
        ...(typeof call.judged[turn.turn]?.stage === 'number'
          ? { stage: call.judged[turn.turn]?.stage as number }
          : {}),
      },
    ];
  });
}
