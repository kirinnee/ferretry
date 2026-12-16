import {
  SPEAKER_DROP_CODES,
  type SpeakerAnswer,
  type SpeakerDropCode,
  type SpeakerVerdict,
} from '../../../contract/speaker.ts';
import { stopsSpeech } from '../../../contract/backchannel.ts';
import { SPEAKER_THRESHOLDS, type SpeakerThresholds } from './thresholds.ts';
import { cosine, normalised, weightedMean } from './vectors.ts';

/**
 * THE SPEAKER LOCK: whose voice a finished turn is. PURE: no I/O, no clock (the caller passes the time), no logging. The
 * voiceprint lives in this object only, is never written or logged, and is gone when the stream drops the object.
 *
 * LEARNING. The turns after Talk are the caller by definition: each is accepted and its voice learned until
 * `enrolSeconds` of speech is held, then the lock is `locked`. A voiceprint is the duration-weighted mean of its embeddings.
 *
 * MATCHING. An utterance's score is the cosine to the nearest voiceprint (the caller's, and any voice let in).
 *  - at least `longSeconds` of speech: accepted at `acceptScore`, else `other`;
 *  - shorter ("yeah", "stop"): too little audio to judge, so accepted on a strong score, or just after an accepted turn, or when
 *    it is a stop word said over the reply; otherwise `unsure`. Only a turn accepted on its VOICE moves the "just after" clock, so
 *    a video's run of short blips cannot keep itself in.
 *  - the voiceprint adapts only from long, strong turns, and its weight is capped so it keeps adapting.
 *
 * ASKING. Turns rejected as `other` are remembered for `askWindowMs`; enough of them open ONE question (ids count up from 0)
 * unless the person already said ignore. While it is open the other voice stays dropped (the person's own turns are still
 * matched as usual) and no second question opens.
 */

export interface Utterance {
  /** The voice in the turn, as a unit vector. */
  readonly embedding: Float32Array;
  /** Seconds of speech in the turn. */
  readonly seconds: number;
  /** When the turn ended, on the stream clock. */
  readonly atMs: number;
  /** The reply was being heard when the turn began. */
  readonly overReply: boolean;
  /** The turn's final words: only read for a stop word said over the reply. */
  readonly words: string;
}

export interface Judgement {
  readonly verdict: SpeakerVerdict;
  /** Set when the turn is not let through. */
  readonly code?: SpeakerDropCode;
  /** The score the verdict rests on; absent while the voice is only being learned. */
  readonly score?: number;
  /** The id of the question THIS turn opened. */
  readonly asked?: number;
}

interface Voiceprint {
  /** The weighted sum of the unit vectors it is made of. */
  sum: Float32Array;
  /** Seconds it stands for. */
  weight: number;
  /** `sum`, normalised: what a score is taken against. */
  unit: Float32Array;
}

interface Rejection {
  readonly embedding: Float32Array;
  readonly seconds: number;
  readonly atMs: number;
}

/** Every embedding weighs at least this many seconds, so a voiceprint never has zero weight. */
const MIN_WEIGHT = 0.1;
/** The most rejected turns remembered: a window of one-second turns holds about this many at most. */
const REJECTIONS_KEPT = 64;

/** A voiceprint is made from its first embedding. */
const voiceprintOf = (embedding: Float32Array, weight: number): Voiceprint => ({
  sum: embedding.map(value => value * weight),
  weight,
  unit: normalised(embedding),
});

export class SpeakerLock {
  private voiceprints: Voiceprint[] = [];
  /** Voiceprints the person said were not them (`me`): kept only to recognise that voice again while learning. */
  private thrown: Float32Array[] = [];
  private learned = 0;
  private lastAcceptedEnd: number | undefined;
  private rejections: Rejection[] = [];
  private openAsk: number | undefined;
  private nextAsk = 0;
  private ignored = false;

  constructor(private readonly t: SpeakerThresholds = SPEAKER_THRESHOLDS) {}

  get state(): 'learning' | 'locked' {
    return this.voiceprints.length > 0 && this.learned >= this.t.enrolSeconds ? 'locked' : 'learning';
  }

  /** The id of the open question, if any. */
  get ask(): number | undefined {
    return this.openAsk;
  }

  /** How many voices are accepted (0 while learning). */
  get voices(): number {
    return this.voiceprints.length;
  }

  /**
   * The provisional verdict for a turn that is still open and already long enough to judge: nothing is learned, remembered or
   * asked. While learning the caller is whoever is speaking.
   */
  peek(embedding: Float32Array): SpeakerVerdict {
    const unit = normalised(embedding);
    if (this.state === 'learning') return this.sameAsThrown(unit) ? 'other' : 'me';
    return this.best(unit) >= this.t.acceptScore ? 'me' : 'other';
  }

  /** The verdict on a finished turn, and what it changes. */
  judge(turn: Utterance): Judgement {
    const unit = normalised(turn.embedding);
    return this.state === 'learning' ? this.whileLearning(turn, unit) : this.whileLocked(turn, unit);
  }

  /**
   * The person's answer to the open question. A stale id (not the open one) changes nothing and returns `false`.
   * `me` starts learning again from the NEXT turns; `admit` accepts the voice of the last minute's rejected turns as well;
   * `ignore` keeps dropping it and never asks again.
   */
  answer(ask: number, answer: SpeakerAnswer, nowMs: number): boolean {
    if (this.openAsk === undefined || ask !== this.openAsk) return false;
    this.openAsk = undefined;
    if (answer === 'ignore') this.ignored = true;
    else if (answer === 'me') {
      // The dropped turns are never learned from, and a voice that matches the thrown-away print is the TV that enrolled first.
      this.thrown = this.voiceprints.map(voiceprint => voiceprint.unit);
      this.voiceprints = [];
      this.learned = 0;
      this.lastAcceptedEnd = undefined;
      this.rejections = [];
    } else {
      const recent = this.rejectedSince(nowMs);
      const unit = weightedMean(recent.map(each => ({ vector: each.embedding, weight: each.seconds })));
      if (unit !== undefined && this.voiceprints.length < this.t.voiceprintsMax)
        this.voiceprints.push(
          voiceprintOf(
            unit,
            recent.reduce((sum, each) => sum + each.seconds, 0),
          ),
        );
      this.rejections = [];
    }
    return true;
  }

  private whileLearning(turn: Utterance, unit: Float32Array): Judgement {
    if (this.sameAsThrown(unit)) return this.reject(turn, unit, this.thrownScore(unit));
    this.learn(unit, turn.seconds);
    this.learned += turn.seconds;
    this.lastAcceptedEnd = turn.atMs;
    return { verdict: 'me' };
  }

  private whileLocked(turn: Utterance, unit: Float32Array): Judgement {
    const score = this.best(unit);
    const t = this.t;
    if (turn.seconds >= t.longSeconds) {
      if (score < t.acceptScore) return this.reject(turn, unit, score);
      this.accept(turn, unit, score);
      return { verdict: 'me', score };
    }
    if (score >= t.shortStrongScore) {
      this.accept(turn, unit, score);
      return { verdict: 'me', score };
    }
    const justAfter = this.lastAcceptedEnd !== undefined && turn.atMs - this.lastAcceptedEnd <= t.shortGraceMs;
    if (justAfter || (turn.overReply && stopsSpeech(turn.words))) return { verdict: 'me', score };
    return { verdict: 'unsure', code: SPEAKER_DROP_CODES.unsure, score };
  }

  /** A turn accepted on its voice: it moves the "just after" clock and may adapt the voiceprint it matched. */
  private accept(turn: Utterance, unit: Float32Array, score: number): void {
    this.lastAcceptedEnd = turn.atMs;
    if (turn.seconds < this.t.updateSeconds || score < this.t.updateScore) return;
    const nearest = this.voiceprints.reduce((a, b) => (cosine(b.unit, unit) > cosine(a.unit, unit) ? b : a));
    this.learn(unit, turn.seconds, nearest);
  }

  /** Adds a voice to a voiceprint (a new one when none is given), capping its weight so it keeps adapting. */
  private learn(unit: Float32Array, seconds: number, into?: Voiceprint): void {
    const weight = Math.min(Math.max(seconds, MIN_WEIGHT), this.t.weightCapSeconds);
    if (into === undefined) {
      const existing = this.voiceprints[0];
      if (existing === undefined) this.voiceprints.push(voiceprintOf(unit, weight));
      else this.learn(unit, seconds, existing);
      return;
    }
    const keep = Math.min(1, Math.max(0, (this.t.weightCapSeconds - weight) / into.weight));
    const sum = new Float32Array(into.sum.length);
    for (let index = 0; index < sum.length; index += 1)
      sum[index] = (into.sum[index] ?? 0) * keep + (unit[index] ?? 0) * weight;
    into.sum = sum;
    into.weight = into.weight * keep + weight;
    into.unit = normalised(sum);
  }

  private reject(turn: Utterance, unit: Float32Array, score: number): Judgement {
    const t = this.t;
    this.rejections = [
      ...this.rejectedSince(turn.atMs),
      { embedding: unit, seconds: turn.seconds, atMs: turn.atMs },
    ].slice(-REJECTIONS_KEPT);
    const seconds = this.rejections.reduce((sum, each) => sum + each.seconds, 0);
    const asking =
      !this.ignored &&
      this.openAsk === undefined &&
      this.voiceprints.length < t.voiceprintsMax &&
      (this.rejections.length >= t.askTurns || seconds >= t.askSeconds);
    if (asking) {
      this.openAsk = this.nextAsk;
      this.nextAsk += 1;
    }
    return {
      verdict: 'other',
      code: SPEAKER_DROP_CODES.other,
      score,
      ...(asking ? { asked: this.openAsk } : {}),
    };
  }

  /** The rejected turns of the last `askWindowMs` before `nowMs` (the list is trimmed as it is read, so it stays small). */
  private rejectedSince(nowMs: number): Rejection[] {
    return this.rejections.filter(each => each.atMs >= nowMs - this.t.askWindowMs);
  }

  private best(unit: Float32Array): number {
    return this.voiceprints.reduce((top, voiceprint) => Math.max(top, cosine(voiceprint.unit, unit)), -1);
  }

  private thrownScore(unit: Float32Array): number {
    return this.thrown.reduce((top, each) => Math.max(top, cosine(each, unit)), -1);
  }

  private sameAsThrown(unit: Float32Array): boolean {
    return this.thrownScore(unit) >= this.t.thrownScore;
  }
}
