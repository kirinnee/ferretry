/**
 * THE SECOND-STAGE VARIANTS: the product's own `SpeakerLock` with stage 2, replayed on the calls' turns (no speech-to-text, no real
 * time), to say WHICH rule dropped each wrong turn and what each way of making the stage-2 comparison does to the three gate
 * numbers. A variant is a subclass of the lock that changes only what stage 2 compares with (the enrolment, the current adapted
 * print, or the higher of the two) and, for `confirm`, how the enrolment grows. Everything else is the product's code.
 */
import type { SpeakerEmbedder } from '../../../contract/speaker.ts';
import { SpeakerLock } from '../../../daemon/lib/speaker/lock.ts';
import { cosine } from '../../../daemon/lib/speaker/vectors.ts';
import { type ScoredWindow, readTurn } from '../../../daemon/lib/speaker/reading.ts';
import { lastRanges, meRanges, rangesSeconds } from '../../../daemon/lib/speaker/stretch.ts';
import { SPEAKER_THRESHOLDS, type SpeakerThresholds } from '../../../daemon/lib/speaker/thresholds.ts';
import { RATE } from './mix.ts';
import type { ReplayTurn } from './replay.ts';

const MARGIN_TOTAL_S = 0.6;

type Against = 'enrolment' | 'current' | 'max';

export interface VariantSpec {
  readonly name: string;
  readonly against: Against;
  /** The stage-2 bar for a stretch of 3 s or more. */
  readonly longBar: number;
  /** Grow the enrolment to this many seconds from the first clean turns (every window >= `cleanScore`) before adapting. */
  readonly confirmSeconds?: number;
  /** The stage-2 bar for a stretch of 1.5-3 s (the product's `stageTwoMidScore` when absent). */
  readonly midBar?: number;
  /**
   * CONTINUITY GRACE: a turn of 1-3 s with no `other` window (its best window is at least `minScore`) that the lock dropped is
   * accepted when it starts within `seconds` after the end of a turn the lock accepted.
   */
  readonly grace?: { readonly seconds: number; readonly minScore: number };
}

/** A window this strong, in a turn with no other or unsure window, may grow the enrolment. */
const CLEAN_SCORE = 0.55;

interface Print {
  base: Float32Array;
  baseWeight: number;
  adapt: Float32Array;
  unit: Float32Array;
}

const normalise = (vector: Float32Array): Float32Array => {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map(value => value / norm);
};

class VariantLock extends SpeakerLock {
  constructor(
    private readonly spec: VariantSpec,
    thresholds: SpeakerThresholds,
  ) {
    super(thresholds);
    // The product's stage 2 scores a stretch against the current print only (`best`, private); a variant swaps that one comparison.
    (this as unknown as { stageTwo: unknown }).stageTwo = (
      stretch: { embedding?: Float32Array; seconds: number } | undefined,
    ) => {
      if (stretch?.embedding === undefined) return {};
      const score = this.enrolmentScore(stretch.embedding);
      const bar =
        stretch.seconds >= thresholds.stageTwoLongSeconds ? thresholds.stageTwoLongScore : thresholds.stageTwoMidScore;
      return { passed: score >= bar, score };
    };
  }

  private get prints(): Print[] {
    return (this as unknown as { voiceprints: Print[] }).voiceprints;
  }

  /** What a stretch scores against the enrolment and against the current print (the nearest of each). */
  both(embedding: Float32Array): { enrolment: number; current: number } {
    const unit = normalise(embedding);
    let enrolment = -1;
    let current = -1;
    for (const print of this.prints) {
      enrolment = Math.max(enrolment, cosine(print.base, unit));
      current = Math.max(current, cosine(print.unit, unit));
    }
    return { enrolment, current };
  }

  enrolmentScore(embedding: Float32Array): number {
    const { enrolment, current } = this.both(embedding);
    return this.spec.against === 'enrolment'
      ? enrolment
      : this.spec.against === 'current'
        ? current
        : Math.max(enrolment, current);
  }

  /** The windows that may adapt the print, taken out so the turn can grow the enrolment with them instead. */
  takeAdaptable(): { unit: Float32Array; seconds: number }[] {
    const own = this as unknown as { adaptable: { unit: Float32Array; seconds: number }[] };
    const taken = own.adaptable;
    own.adaptable = [];
    return taken;
  }

  /** Grows the enrolment (the first print) with these windows. */
  growEnrolment(windows: readonly { unit: Float32Array; seconds: number }[]): void {
    const print = this.prints[0];
    const target = this.spec.confirmSeconds;
    if (print === undefined || target === undefined) return;
    for (const window of windows) {
      const weight = Math.min(Math.max(window.seconds, 0.1), target - print.baseWeight);
      if (weight <= 0) break;
      print.base = print.base.map((value, index) => value + (window.unit[index] ?? 0) * weight);
      print.baseWeight += weight;
      print.unit = normalise(print.base.map((value, index) => value + (print.adapt[index] ?? 0)));
    }
  }

  get enrolmentSeconds(): number {
    return this.prints[0]?.baseWeight ?? 0;
  }
}

type Rule = 'accepted' | 'window bars (no caller window)' | 'stage 2' | 'short rule' | 'learning';

export interface TurnRecord {
  readonly kind: ReplayTurn['kind'];
  readonly speaker: string;
  readonly mixed: boolean;
  readonly seconds: number;
  readonly lockBefore: 'learning' | 'locked';
  readonly scores: readonly number[];
  readonly verdict: 'me' | 'other' | 'unsure';
  readonly rule: Rule;
  readonly stretchSeconds: number | undefined;
  readonly stage: number | undefined;
  readonly stageBar: number | undefined;
  readonly vsEnrolment: number | undefined;
  readonly vsCurrent: number | undefined;
  /** Seconds from the end of the last accepted turn to the start of this one (undefined before any). */
  readonly sinceAccepted: number | undefined;
  /** The grace let this turn through. */
  readonly byGrace: boolean;
}

/** One call's turns through the product lock (made as the variant says), with the reason for each verdict. */
export async function runVariant(
  turns: readonly ReplayTurn[],
  embedder: SpeakerEmbedder,
  spec: VariantSpec,
  base: SpeakerThresholds = SPEAKER_THRESHOLDS,
): Promise<TurnRecord[]> {
  const t: SpeakerThresholds = {
    ...base,
    stageTwoLongScore: spec.longBar,
    ...(spec.midBar === undefined ? {} : { stageTwoMidScore: spec.midBar }),
  };
  const lock = new VariantLock(spec, t);
  const out: TurnRecord[] = [];
  /** The end (scenario ms) of the last turn the lock accepted: what the grace counts from. */
  let lastAcceptedEnd: number | undefined;
  for (const turn of turns) {
    const lockBefore = lock.state;
    lock.beginTurn();
    const scored: ScoredWindow[] = [];
    let best = -1;
    const windowsUnits: { unit: Float32Array; seconds: number; score: number; label: string }[] = [];
    for (const window of turn.windows) {
      const seen = lock.observe({
        embedding: window.embedding,
        seconds: window.seconds,
        atMs: turn.atMs - turn.seconds * 1000 + window.endMs,
        levelDb: window.levelDb,
      });
      scored.push({ startMs: window.startMs, endMs: window.endMs, score: seen.score, label: seen.label });
      windowsUnits.push({
        unit: normalise(window.embedding),
        seconds: window.seconds,
        score: seen.score,
        label: seen.label,
      });
      best = Math.max(best, seen.score);
    }
    const reading = readTurn(scored, turn.seconds * 1000, undefined, t);
    const seconds = Math.max(0, turn.seconds - MARGIN_TOTAL_S);
    // The stretch stage 2 compares: the caller's windows as one piece of audio, the last `stageTwoMaxSeconds` of it.
    let stretch: { seconds: number; embedding?: Float32Array } | undefined;
    let embedding: Float32Array | undefined;
    if (lock.wantsStretch) {
      const ranges = lastRanges(meRanges(scored, turn.seconds * 1000, t), t.stageTwoMaxSeconds);
      if (ranges.length > 0) {
        const stretchSeconds = rangesSeconds(ranges);
        stretch = { seconds: stretchSeconds };
        if (stretchSeconds >= t.stageTwoMidSeconds) {
          const parts = ranges.map(range =>
            turn.audio.subarray(
              Math.max(0, Math.round((range.startMs / 1000) * RATE)),
              Math.min(turn.audio.length, Math.round((range.endMs / 1000) * RATE)),
            ),
          );
          const joined = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
          let at = 0;
          for (const part of parts) {
            joined.set(part, at);
            at += part.length;
          }
          embedding = await embedder.embed(joined);
          stretch = { seconds: stretchSeconds, embedding };
        }
      }
    }
    // Clean turn (every window the caller's, strongly): the enrolment grows from it before adapting does.
    const clean =
      windowsUnits.length > 0 && windowsUnits.every(window => window.label === 'me' && window.score >= CLEAN_SCORE);
    const growing =
      spec.confirmSeconds !== undefined &&
      lockBefore === 'locked' &&
      clean &&
      lock.enrolmentSeconds < spec.confirmSeconds;
    const taken = growing ? lock.takeAdaptable() : [];
    const judgement = lock.judge({
      hasMe: reading.hasMe,
      best,
      seconds,
      atMs: turn.atMs,
      overReply: false,
      words: '',
      ...(stretch === undefined ? {} : { stretch }),
    });
    if (growing && judgement.verdict === 'me') lock.growEnrolment(taken);
    const startMs = turn.atMs - turn.seconds * 1000;
    const sinceAccepted = lastAcceptedEnd === undefined ? undefined : (startMs - lastAcceptedEnd) / 1000;
    let byGrace = false;
    if (
      spec.grace !== undefined &&
      judgement.verdict !== 'me' &&
      lockBefore === 'locked' &&
      seconds >= 1 &&
      seconds < 3 &&
      scored.every(window => window.label !== 'other') &&
      best >= spec.grace.minScore &&
      sinceAccepted !== undefined &&
      sinceAccepted <= spec.grace.seconds
    )
      byGrace = true;
    if (judgement.verdict === 'me') lastAcceptedEnd = turn.atMs;
    const short = seconds < t.longSeconds || (stretch !== undefined && stretch.seconds < t.stageTwoMidSeconds);
    const scores = embedding === undefined ? undefined : lock.both(embedding);
    const bar =
      stretch === undefined
        ? undefined
        : stretch.seconds >= t.stageTwoLongSeconds
          ? t.stageTwoLongScore
          : t.stageTwoMidScore;
    const ruleLock: Rule =
      lockBefore === 'learning'
        ? 'learning'
        : judgement.verdict === 'me'
          ? 'accepted'
          : !reading.hasMe
            ? 'window bars (no caller window)'
            : short
              ? 'short rule'
              : 'stage 2';
    out.push({
      kind: turn.kind,
      speaker: turn.speaker,
      mixed: turn.mixed,
      seconds,
      lockBefore,
      scores: scored.map(window => window.score),
      verdict: byGrace ? 'me' : judgement.verdict,
      rule: byGrace ? 'accepted' : ruleLock,
      stretchSeconds: stretch?.seconds,
      stage: judgement.stage,
      stageBar: bar,
      vsEnrolment: scores?.enrolment,
      vsCurrent: scores?.current,
      sinceAccepted,
      byGrace,
    });
  }
  return out;
}

export interface Counts {
  readonly ownerDropped: number;
  readonly ownerN: number;
  readonly otherAccepted: number;
  readonly otherN: number;
  readonly tvAccepted: number;
  readonly tvN: number;
}

/** The three gate numbers over calls, counted the way the live gate counts them (turns after learning; the owner's whole turns of >= 1 s). */
export function countVariant(calls: readonly (readonly TurnRecord[])[]): Counts {
  let out: Counts = { ownerDropped: 0, ownerN: 0, otherAccepted: 0, otherN: 0, tvAccepted: 0, tvN: 0 };
  for (const call of calls)
    for (const row of call) {
      if (row.lockBefore !== 'locked') continue;
      const accepted = row.verdict === 'me';
      if (row.kind === 'owner' && !row.mixed && row.seconds >= SPEAKER_THRESHOLDS.longSeconds)
        out = { ...out, ownerN: out.ownerN + 1, ownerDropped: out.ownerDropped + (accepted ? 0 : 1) };
      else if (row.kind === 'other')
        out = { ...out, otherN: out.otherN + 1, otherAccepted: out.otherAccepted + (accepted ? 1 : 0) };
      else if (row.kind === 'tv') out = { ...out, tvN: out.tvN + 1, tvAccepted: out.tvAccepted + (accepted ? 1 : 0) };
    }
  return out;
}

const share = (count: number, of: number): string =>
  of === 0 ? 'n/a' : `${((count / of) * 100).toFixed(1)}% (${String(count)}/${String(of)})`;

export function renderVariants(rows: readonly { name: string; counts: Counts }[]): string {
  return [
    '| Variant | owner turns >= 1 s dropped | other voice accepted | TV-only turns accepted |',
    '| --- | --- | --- | --- |',
    ...rows.map(
      row =>
        `| ${row.name} | ${share(row.counts.ownerDropped, row.counts.ownerN)} | ${share(row.counts.otherAccepted, row.counts.otherN)} | ${share(row.counts.tvAccepted, row.counts.tvN)} |`,
    ),
  ].join('\n');
}

const f2 = (value: number | undefined): string => (value === undefined ? '-' : value.toFixed(2));

/** The turns that went the wrong way (the owner dropped, an other voice or the TV let in), with the rule and the scores. */
export function renderWrongTurns(label: string, owner: string, rows: readonly TurnRecord[]): string {
  const wrong = rows.filter(
    row =>
      row.lockBefore === 'locked' &&
      ((row.kind === 'owner' && !row.mixed && row.seconds >= 1 && row.verdict !== 'me') ||
        (row.kind !== 'owner' && row.verdict === 'me')),
  );
  if (wrong.length === 0) return `${label} (owner ${owner}): no turn went the wrong way.`;
  return [
    `${label} (owner ${owner}):`,
    '',
    '| Who | voice | s | verdict | rule | stretch s | stage 2 score | bar | vs enrolment | vs current | window scores |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...wrong.map(
      row =>
        `| ${row.kind} | ${row.speaker} | ${row.seconds.toFixed(1)} | ${row.verdict} | ${row.rule} | ${f2(row.stretchSeconds)} | ${f2(row.stage)} | ${f2(row.stageBar)} | ${f2(row.vsEnrolment)} | ${f2(row.vsCurrent)} | ${row.scores.map(score => score.toFixed(2)).join(' ')} |`,
    ),
  ].join('\n');
}

export const VARIANTS: readonly VariantSpec[] = [
  { name: 'g0) as built (stage 2 vs the current print, .47 / .40)', against: 'current', longBar: 0.47 },
  {
    name: 'g1) g0 + continuity grace, 8 s, unsure at best (>= .30)',
    against: 'current',
    longBar: 0.47,
    grace: { seconds: 8, minScore: 0.3 },
  },
  {
    name: 'g2) g1 + mid bar .42',
    against: 'current',
    longBar: 0.47,
    midBar: 0.42,
    grace: { seconds: 8, minScore: 0.3 },
  },
  {
    name: 'g3) g1 + mid bar .44',
    against: 'current',
    longBar: 0.47,
    midBar: 0.44,
    grace: { seconds: 8, minScore: 0.3 },
  },
  {
    name: 'g4) g2 with a 5 s grace',
    against: 'current',
    longBar: 0.47,
    midBar: 0.42,
    grace: { seconds: 5, minScore: 0.3 },
  },
];

/** Of the other-voice turns heard after learning, the share that began within `seconds` after the end of an accepted owner turn (what a grace of that length could leak). */
export function graceExposure(
  calls: readonly (readonly TurnRecord[])[],
  seconds: number,
): { within: number; of: number; shortNoOther: number } {
  let within = 0;
  let of = 0;
  let shortNoOther = 0;
  for (const call of calls)
    for (const row of call) {
      if (row.kind !== 'other' || row.lockBefore !== 'locked') continue;
      of += 1;
      const near = row.sinceAccepted !== undefined && row.sinceAccepted <= seconds;
      if (near) within += 1;
      if (
        near &&
        row.seconds >= 1 &&
        row.seconds < 3 &&
        row.scores.every(score => score >= SPEAKER_THRESHOLDS.otherScore)
      )
        shortNoOther += 1;
    }
  return { within, of, shortNoOther };
}
