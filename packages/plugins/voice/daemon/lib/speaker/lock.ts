import {
  SPEAKER_DROP_CODES,
  type SpeakerAnswer,
  type SpeakerDropCode,
  type SpeakerVerdict,
} from '../../../contract/speaker.ts';
import { hasStopWord, stopsSpeech } from '../../../contract/backchannel.ts';
import { labelOf, type WindowLabel } from './reading.ts';
import { SPEAKER_THRESHOLDS, type SpeakerThresholds } from './thresholds.ts';
import { cosine, median, normalised, weightedMean } from './vectors.ts';

/**
 * THE SPEAKER LOCK: whose voice a stretch of speech is. PURE: no I/O, no clock (the caller passes the time), no logging. The
 * voiceprint lives in this object only, is never written or logged, and is gone when the stream drops the object.
 *
 * IT JUDGES WINDOWS. {@link observe} takes each window of an open turn as it is embedded (1.5 s, every 0.75 s) and says `me`,
 * `other` or `unsure` (`reading.ts` turns a row of them into a turn's words); {@link judge} settles the turn once it is over.
 *
 * LEARNING. The windows after Talk are the caller by definition: each is learned until `enrolSeconds` of windows are held, then
 * the lock is `locked`. A voiceprint is the duration-weighted mean of its windows.
 *
 * MATCHING. A window's score is the cosine to the nearest voiceprint (the caller's, and any voice let in). A `me` window scoring
 * `updateScore` or more adapts the voiceprint, but only when the whole turn was the caller's clear voice (no `other`, no `unsure`
 * window), and never so far that the enrolment is under `enrolShareMin` of it.
 *
 * A TURN is the caller's when some of its words are. Under `longSeconds` of speech ("yeah", "stop") it is too little audio to
 * judge on windows: it is accepted on a strong score, or just after an accepted turn, or when it is a stop word said over the
 * reply; otherwise `unsure`. Only a turn accepted on its VOICE moves the "just after" clock, so a video's run of short blips
 * cannot keep itself in.
 *
 * STAGE 2. A turn with `me` windows is also judged as a whole: its `me` windows are embedded as ONE stretch and compared with the
 * CURRENT print (the one the windows are judged against, as adapted), at a bar that grows with the stretch's length (a lookalike voice passes window by window
 * and fails here). A stretch under `stageTwoMidSeconds` is judged by the short-turn rules, as a turn that short is.
 *
 * RE-LEARNING. After the person answers `me`, the voiceprint is learned again from LOUD windows: a window counts (is learned, and its
 * words may be sent) when it is at least `relearnLoudAnyDb` (6 dB) above the median level of the windows that matched the voice
 * thrown away in the last `roomWindowMs` (the wrong voice the lock was on: the TV that enrolled first), WHATEVER its cosine to the
 * thrown prints (the person and the TV voice can be lookalikes) short of `relearnThrownSame` (.65: that is the thrown voice itself, a loud ad), or at least `relearnLoudDb` (3 dB) above it AND under `thrownScore`
 * to every thrown print. There is no relaxation over time. The `other` windows are NOT the reference: in the TV-first case they are the
 * person's own, so a bar above them would never let the person in. With no window of the thrown voice in that span there is no
 * loudness rule (a window counts unless it matches a thrown print). Every other window is `other` and its words are dropped. (The
 * first learning, at Talk, takes whatever is spoken.)
 *
 * THE REPLY'S ECHO. A window heard over or near the reply (decided PER WINDOW from when it was captured: inside a run of the reply's
 * sound or its echo tail) is labelled but not learned from: while learning it is not enrolled (the machine's voice must never become
 * the print) and once locked it is not remembered, nor adapted from, toward the question below. A turn that BEGAN over or near the reply
 * is not counted as dropped either, but its windows clear of the reply and its tail count like any other. Declared GAP: a TV that
 * talks only while the reply plays never opens that question.
 *
 * ASKING. Turns dropped as `other`, and the seconds of `other` windows, are remembered for `askWindowMs`; enough of either opens
 * ONE question (ids count up from 0) unless the person already said ignore. While it is open the other voice stays dropped (the
 * person's own turns are still matched as usual) and no second question opens. After any answer none opens for `askCooldownMs`.
 */

/** A window of an open turn, embedded: its voice, the seconds of NEW audio it stands for, and when (stream clock). */
export interface WindowObservation {
  readonly embedding: Float32Array;
  readonly seconds: number;
  readonly atMs: number;
  /** The window's audio level (dB RMS), when known: re-learning is loudness-gated. */
  readonly levelDb?: number;
  /**
   * This window was heard over or near the reply (inside a run of its sound or its echo tail, by the window's own capture time): the
   * machine's own voice coming back through the microphone (or a TV heard under it) is labelled like any window, but never ENROLLED
   * while learning and never REMEMBERED toward a question. A window clear of the reply counts, whenever its turn began.
   */
  readonly overReply?: boolean;
}

/** A window's level and when it was heard (stream clock). */
export interface WindowLevel {
  readonly db: number;
  readonly atMs: number;
}

export interface ObservedWindow {
  readonly label: WindowLabel;
  /** The cosine to the nearest voiceprint; 1 while the voice is only being learned. */
  readonly score: number;
}

/** A turn that is over, as the lock needs it. */
export interface TurnSummary {
  /** Some of the turn is the caller's (`readTurn`). */
  readonly hasMe: boolean;
  /** The best window score in the turn. */
  readonly best: number;
  /** Seconds of speech in the turn. */
  readonly seconds: number;
  /** When the turn ended, on the stream clock. */
  readonly atMs: number;
  /** The reply was being heard when the turn began. */
  readonly overReply: boolean;
  /**
   * The turn began over the reply or within the echo tail after its sound ({@link overReply} is the projection of what plays, which a
   * hush or a page that paused the reply can leave false while the owner is still cutting it).
   */
  readonly nearReply?: boolean;
  /** The turn's final words: only read for a stop word said over the reply or just after its sound. */
  readonly words: string;
  /**
   * The turn carries on an utterance the stream cut short (another voice kept talking): the same run, so not a SECOND dropped
   * turn. Its seconds of `other` windows still count: they are new audio.
   */
  readonly continues?: boolean;
  /**
   * The turn's `me` windows as one stretch (stage 2): its seconds of audio, and its voice. Absent when the turn had no stretch to
   * compare; `embedding` is absent when the stretch was not embedded (too short, or the embed failed): the windows' verdict stands.
   */
  readonly stretch?: { readonly seconds: number; readonly embedding?: Float32Array };
  /**
   * A short turn of the caller's, held for more speech, that this turn carries on (V2): its seconds of speech and its best window.
   * The two are judged as ONE turn on the evidence of both: the seconds add up and the best is the better of the two.
   */
  readonly joined?: { readonly seconds: number; readonly best: number };
}

export interface Judgement {
  readonly verdict: SpeakerVerdict;
  /** Stage 2's score (the stretch against the current print), when it ran. */
  readonly stage?: number;
  /** Set when the turn is not let through. */
  readonly code?: SpeakerDropCode;
  /** The id of the question THIS turn opened. */
  readonly asked?: number;
}

interface Voiceprint {
  /** The enrolment: the weighted sum of the windows it was made from, and the seconds they stand for. Never changes once locked. */
  base: Float32Array;
  baseWeight: number;
  /** What has been adapted in since (a rolling sum): its weight never passes the enrolment's share. */
  adapt: Float32Array;
  adaptWeight: number;
  /** `base + adapt`, normalised: what a score is taken against. */
  unit: Float32Array;
}

interface RejectedWindow {
  readonly embedding: Float32Array;
  readonly seconds: number;
  readonly atMs: number;
}

/** Every window weighs at least this many seconds, so a voiceprint never has zero weight. */
const MIN_WEIGHT = 0.1;
/** The most rejected windows remembered: a minute of 0.75 s hops is 80. */
const REJECTED_KEPT = 120;
/** The most dropped turns remembered. */
const TURNS_KEPT = 32;
/** The most window levels remembered (two minutes of 0.75 s hops). */
const LEVELS_KEPT = 160;

const voiceprintOf = (embedding: Float32Array, weight: number): Voiceprint => ({
  base: embedding.map(value => value * weight),
  baseWeight: weight,
  adapt: new Float32Array(embedding.length),
  adaptWeight: 0,
  unit: normalised(embedding),
});

export class SpeakerLock {
  private voiceprints: Voiceprint[] = [];
  /** Voiceprints the person said were not them (`me`): kept only to recognise that voice again while learning. */
  private thrown: Float32Array[] = [];
  private learned = 0;
  /** The turn now ending had windows learned as the caller (so it is the caller's whatever they scored). */
  private learnedThisTurn = false;
  /** The turn now ending had a window that was not the caller's clear voice (`other` or `unsure`): no adapting from it. */
  private mixedTurn = false;
  /** The windows of the open turn that are clear enough to adapt the voiceprint from, once the turn proves clean. */
  private adaptable: { readonly unit: Float32Array; readonly seconds: number }[] = [];
  private lastAcceptedEnd: number | undefined;
  /** While a question is open: when it opened. The minute of `other` windows it was asked about counts back from here until it is answered. */
  private askedAtMs: number | undefined;
  private rejectedWindows: RejectedWindow[] = [];
  private droppedTurns: number[] = [];
  private openAsk: number | undefined;
  /** The print epoch the open question was asked under: an answer applies only while the lock is still in it. */
  private askEpoch = 0;
  /** Counts every change of WHICH print is held: locked, thrown, discarded, learned again, a voice let in. */
  private epoch = 0;
  private nextAsk = 0;
  /** The voices the person said to ignore (their rejected windows' mean): a question about one of them is never asked again. */
  private ignored: Float32Array[] = [];
  /**
   * The levels of the windows of the voiceprint held (the `me` windows, while it is not being learned again), and then of the
   * windows that match a voice thrown away: what the WRONG voice sounds like, for the loudness rule of re-learning. `other`
   * windows are never added: they are not the wrong voice (the person's own, in the TV-first case).
   */
  private referenceLevels: WindowLevel[] = [];
  /** No question opens before this (stream clock): set by every answer. */
  private coolUntil: number | undefined;

  constructor(private readonly t: SpeakerThresholds = SPEAKER_THRESHOLDS) {}

  get state(): 'learning' | 'locked' {
    return this.voiceprints.length > 0 && this.learned >= this.t.enrolSeconds ? 'locked' : 'learning';
  }

  /** The person said `me` and the voiceprint is being learned again (so the loudness rule applies). */
  get relearning(): boolean {
    return this.state === 'learning' && this.thrown.length > 0;
  }

  /** Windows are judged against a voiceprint (and another voice counts as silence): locked, or learning again. */
  get judging(): boolean {
    return this.state === 'locked' || this.relearning;
  }

  /** Whether a turn ending now is judged as a whole (stage 2): the voiceprint is held and this turn did not learn it. */
  get wantsStretch(): boolean {
    return this.state === 'locked' && !this.learnedThisTurn;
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
   * What a window with this voice would be, changing nothing. While learning the caller is whoever talks, but not the thrown-away
   * voice; and when learning AGAIN, only a window loud enough over the room. A voice that is not learned scores 0: it is not the
   * caller, and a strong score against a print thrown away must never read as the caller's.
   */
  label(embedding: Float32Array, level?: WindowLevel): ObservedWindow {
    const { quiet: _quiet, ...window } = this.classify(normalised(embedding), level);
    return window;
  }

  /** {@link label}, and whether the window was rejected ONLY for being too quiet (it is not the room: see {@link observe}). */
  private classify(unit: Float32Array, level?: WindowLevel): ObservedWindow & { readonly quiet: boolean } {
    if (this.state === 'learning') {
      const thrown = this.thrownScore(unit);
      const matches = thrown >= this.t.thrownScore;
      const over = this.relearning ? this.overRoom(level) : undefined;
      // Loud enough over the room counts whatever it sounds like (short of being the thrown voice itself); a little over it counts only when it is not a thrown voice.
      if (over !== undefined && over >= this.t.relearnLoudAnyDb && thrown < this.t.relearnThrownSame)
        return { label: 'me', score: 1, quiet: false };
      if (matches) return { label: 'other', score: 0, quiet: false };
      return over !== undefined && over < this.t.relearnLoudDb
        ? { label: 'other', score: 0, quiet: true }
        : { label: 'me', score: 1, quiet: false };
    }
    const score = this.best(unit);
    return { label: labelOf(score, this.t), score, quiet: false };
  }

  /** A window of the open turn has been embedded: label it, and learn from it or remember it as another voice. */
  observe(window: WindowObservation): ObservedWindow {
    const unit = normalised(window.embedding);
    const level = window.levelDb === undefined ? undefined : { db: window.levelDb, atMs: window.atMs };
    const relearning = this.relearning;
    const { quiet, ...seen } = this.classify(unit, level);
    // The reference is the wrong voice: the voiceprint's own windows until it is thrown away, then the windows that match it.
    // A window turned away only for being quiet is no evidence of it (it may be the person at a low level): counting it would
    // make the loudness bar renew itself.
    const wrong = relearning ? seen.label === 'other' && !quiet : seen.label === 'me';
    if (wrong && level !== undefined && window.overReply !== true)
      this.referenceLevels = [...this.levelsSince(level.atMs), level].slice(-LEVELS_KEPT);
    if (window.overReply === true) return this.overTheReply(seen);
    if (this.state === 'learning') {
      if (seen.label === 'me') {
        this.enrol(unit, window.seconds);
        this.learned += window.seconds;
        // Learning completed: a new print is held, so a question opened while it was learned is about another one: close it.
        if (this.learned >= this.t.enrolSeconds) {
          this.epoch += 1;
          this.openAsk = undefined;
          this.askedAtMs = undefined;
        }
        this.learnedThisTurn = true;
        return { label: 'me', score: this.voiceprints.length > 1 ? this.best(unit) : 1 };
      }
    } else if (seen.label === 'me' && seen.score >= this.t.updateScore) {
      this.adaptable.push({ unit, seconds: window.seconds });
    }
    if (seen.label !== 'me') this.mixedTurn = true;
    if (seen.label === 'other')
      this.rejectedWindows = [
        ...this.rejectedSince(window.atMs),
        { embedding: unit, seconds: window.seconds, atMs: window.atMs },
      ].slice(-REJECTED_KEPT);
    return seen;
  }

  /** A window heard over or near the reply: its label stands, but it teaches the lock nothing and is remembered for nothing. */
  private overTheReply(seen: ObservedWindow): ObservedWindow {
    if (seen.label !== 'me') this.mixedTurn = true;
    return seen;
  }

  /**
   * "That was me": the person says a turn this lock dropped was theirs, so its windows (all of them, whatever they scored) are
   * a clean sample of their voice. They adapt the enrolled voiceprint like a clear turn of theirs would, under the same cap (the
   * enrolment stays at least `enrolShareMin` of the print). Nothing else changes: no re-learning, no question, no state. While no
   * print is held (learning, or learning again) there is nothing to adapt and this does nothing; it returns whether it adapted.
   */
  adaptFrom(windows: readonly { readonly embedding: Float32Array; readonly seconds: number }[]): boolean {
    const into = this.voiceprints[0];
    if (this.state !== 'locked' || into === undefined) return false;
    for (const each of windows) this.adapt(into, normalised(each.embedding), each.seconds);
    return windows.length > 0;
  }

  /** Whether this voice is one the person said was not them (a print thrown away): the thrown voice's own windows, while learning again. */
  matchesThrown(embedding: Float32Array): boolean {
    return this.thrownScore(normalised(embedding)) >= this.t.thrownScore;
  }

  /** A turn is opening (or was given up): nothing of the turn before is carried into it, whatever became of that one. */
  beginTurn(): void {
    this.learnedThisTurn = false;
    this.mixedTurn = false;
    this.adaptable = [];
  }

  /** The verdict on a finished turn, and what it changes. */
  judge(turn: TurnSummary): Judgement {
    const t = this.t;
    const learning = this.learnedThisTurn;
    this.learnedThisTurn = false;
    const adaptable = this.mixedTurn ? [] : this.adaptable;
    this.adaptable = [];
    this.mixedTurn = false;
    // A held short turn counts with this one: the seconds add up, the best is the better of the two (its stretch was never embedded).
    const { joined } = turn;
    const best = Math.max(turn.best, joined?.best ?? -1);
    const seconds = turn.seconds + (joined?.seconds ?? 0);
    // A stretch of `me` windows too short to compare is judged as a short turn is.
    const short =
      seconds < t.longSeconds ||
      (joined === undefined && turn.stretch !== undefined && turn.stretch.seconds < t.stageTwoMidSeconds);
    const comparable = turn.stretch?.embedding !== undefined && turn.stretch.seconds >= t.stageTwoMidSeconds;
    const stage = learning || short || !turn.hasMe || !comparable ? undefined : this.stageTwo(turn.stretch);
    // Held seconds cannot vouch for a lookalike's embedded stretch. Without one, joining weak blips is still weak evidence.
    const joinedPasses = joined === undefined || comparable || best >= t.shortStrongScore;
    let accepted =
      learning || (short ? best >= t.shortStrongScore : turn.hasMe && joinedPasses && stage?.passed !== false);
    if (accepted) {
      this.lastAcceptedEnd = turn.atMs;
      // Only a turn that was the caller's clear voice from end to end adapts the print: a mixed turn is how a TV got in.
      for (const each of adaptable) {
        const nearest = this.nearest(each.unit);
        if (nearest !== undefined) this.adapt(nearest, each.unit, each.seconds);
      }
    } else if (short) {
      // Too short to judge: let through just after the caller, or as a stop word said over the reply; never a reason to ask.
      // (A short turn that scores as another voice is not let through by the clock: the end of a cut-off TV is a short turn too.)
      // Just after the caller's turn the bar is `otherScore`, EXCEPT over or near the reply: there another voice's short phrase must
      // score `bareStopScore` too (a TV or a second person talking over the reply right after the caller is the usual case).
      // Outside the reply a short phrase of another voice scoring >= `otherScore` within `shortGraceMs` is still sent: a declared GAP.
      const justAfter =
        this.lastAcceptedEnd !== undefined &&
        turn.atMs - this.lastAcceptedEnd <= t.shortGraceMs &&
        best >= (turn.overReply || turn.nearReply === true ? t.bareStopScore : t.otherScore);
      // A stop word is the owner's cut while the reply plays, or just after its sound (it may be paused or hushed): but only in a voice
      // that scores as the caller's (`bareStopScore`); another voice's short phrase over the reply is never sent as the owner's turn
      // (the page still cuts the reply's AUDIO on its own words).
      accepted =
        justAfter ||
        (best >= t.bareStopScore &&
          ((turn.overReply && stopsSpeech(turn.words)) || (turn.nearReply === true && hasStopWord(turn.words))));
      return accepted ? { verdict: 'me' } : { verdict: 'unsure', code: SPEAKER_DROP_CODES.unsure };
    }
    // A turn dropped over or near the reply is not counted either (its windows were not remembered): the reply's echo is no second person.
    const echoed = turn.overReply || turn.nearReply === true;
    const asked = this.asking(turn.atMs, !accepted && turn.continues !== true && !echoed);
    return {
      verdict: accepted ? 'me' : 'other',
      ...(stage?.score === undefined ? {} : { stage: stage.score }),
      ...(accepted ? {} : { code: SPEAKER_DROP_CODES.other }),
      ...(asked === undefined ? {} : { asked }),
    };
  }

  /**
   * The person's answer to the open question. A stale id (not the open one) changes nothing and returns `false`;
   * so does a question asked under another print (the lock has locked, thrown or learned again since): it is closed too.
   * `me` starts learning again from the NEXT windows; `admit` accepts the voice of the last minute's `other` windows as well;
   * `ignore` keeps dropping it and never asks again.
   * While the voiceprint is still being learned (again), `admit` lets nothing in: an admitted voice would become the print the next windows
   * are enrolled into, a blend of the other voice and the person; the question closes and the learning goes on.
   */
  answer(ask: number, answer: SpeakerAnswer, nowMs: number): boolean {
    if (this.openAsk === undefined || ask !== this.openAsk) return false;
    this.openAsk = undefined;
    // The question's sample (kept back to when it opened, however long it stayed open) is read below and let go once answered.
    const asked = this.askedAtMs;
    this.askedAtMs = undefined;
    // Asked under another print (it locked, was thrown or learned again since): nothing it says is about the print held now.
    if (this.askEpoch !== this.epoch) return false;
    this.epoch += 1;
    this.coolUntil = nowMs + this.t.askCooldownMs;
    if (answer === 'ignore')
      this.ignored = [...this.ignored, ...this.rejectedVoice(nowMs, asked)].slice(-this.t.voiceprintsMax);
    else if (answer === 'me') {
      // The dropped windows are never learned from, and a window that matches the thrown-away print is the TV that enrolled first.
      // (Every LOCKED voice thrown away stays recognised: a second `me` in one call must not let the first one back in.) A print
      // that never locked is the person's own half-learned voice (only loud windows that are not a thrown voice are learned while
      // learning again): it is discarded WITHOUT being thrown, or every window of theirs would match it and they could never be learned.
      if (this.state === 'locked')
        this.thrown = [...this.thrown, ...this.voiceprints.map(voiceprint => voiceprint.unit)].slice(
          -this.t.voiceprintsMax,
        );
      this.voiceprints = [];
      this.learned = 0;
      this.lastAcceptedEnd = undefined;
    } else if (this.state === 'locked') {
      const recent = this.unignoredSince(nowMs, asked);
      const unit = weightedMean(recent.map(each => ({ vector: each.embedding, weight: each.seconds })));
      if (unit !== undefined && this.voiceprints.length < this.t.voiceprintsMax)
        this.voiceprints.push(
          voiceprintOf(
            unit,
            recent.reduce((sum, each) => sum + each.seconds, 0),
          ),
        );
    }
    this.rejectedWindows = [];
    this.droppedTurns = [];
    return true;
  }

  /** Opens the question when enough of another voice has been heard: `other` turns dropped, or seconds of `other` windows. */
  private asking(atMs: number, dropped: boolean): number | undefined {
    const t = this.t;
    if (dropped)
      this.droppedTurns = [...this.droppedTurns.filter(at => at >= atMs - t.askWindowMs), atMs].slice(-TURNS_KEPT);
    const turns = this.droppedTurns.filter(at => at >= atMs - t.askWindowMs).length;
    const heard = this.unignoredSince(atMs); // the voices already ignored add nothing to a question about another one
    const seconds = heard.reduce((sum, each) => sum + each.seconds, 0);
    if (this.openAsk !== undefined || this.voiceprints.length >= t.voiceprintsMax) return undefined;
    if (this.coolUntil !== undefined && atMs < this.coolUntil) return undefined;
    if (turns < t.askTurns && seconds < t.askSeconds) return undefined;
    // Ignore is for the voice that was asked about: an ignored one never asks again (judged window by window against its own print,
    // never by a mean its own windows swamp), and another voice still does.
    if (this.ignored.length > 0 && heard.length === 0) return undefined;
    this.askedAtMs = atMs;
    this.openAsk = this.nextAsk;
    this.askEpoch = this.epoch;
    this.nextAsk += 1;
    return this.openAsk;
  }

  /** Stage 2: the stretch's voice against the current print (the windows' own), at the bar for its length. No embedding (or no stretch): no verdict. */
  private stageTwo(stretch: TurnSummary['stretch']): { readonly passed?: boolean; readonly score?: number } {
    if (stretch?.embedding === undefined) return {};
    const t = this.t;
    const score = this.best(normalised(stretch.embedding));
    const bar = stretch.seconds >= t.stageTwoLongSeconds ? t.stageTwoLongScore : t.stageTwoMidScore;
    return { passed: score >= bar, score };
  }

  /** How many dB a window is over the thrown-away voice's median level lately; `undefined` with no level or none of that voice: no rule. */
  private overRoom(level: WindowLevel | undefined): number | undefined {
    if (level === undefined) return undefined;
    const room = median(this.levelsSince(level.atMs).map(each => each.db));
    return room === undefined ? undefined : level.db - room;
  }

  private levelsSince(nowMs: number): WindowLevel[] {
    return this.referenceLevels.filter(each => each.atMs >= nowMs - this.t.roomWindowMs);
  }

  /** Adds a window to the enrolment (a new voiceprint when none is held yet). Only while learning. */
  private enrol(unit: Float32Array, seconds: number): void {
    const weight = Math.max(seconds, MIN_WEIGHT);
    const into = this.voiceprints[0];
    if (into === undefined) {
      this.voiceprints.push(voiceprintOf(unit, weight));
      return;
    }
    into.base = into.base.map((value, index) => value + (unit[index] ?? 0) * weight);
    into.baseWeight += weight;
    into.unit = normalised(into.base.map((value, index) => value + (into.adapt[index] ?? 0)));
  }

  /**
   * Adapts a voiceprint toward a window. What is adapted in is a rolling sum whose weight never passes the enrolment's share, so
   * however long the call, the enrolment stays at least `enrolShareMin` of the print and the voice cannot drift away from it.
   */
  private adapt(into: Voiceprint, unit: Float32Array, seconds: number): void {
    const room = (into.baseWeight * (1 - this.t.enrolShareMin)) / this.t.enrolShareMin;
    const weight = Math.min(Math.max(seconds, MIN_WEIGHT), room);
    const keep = into.adaptWeight === 0 ? 0 : Math.min(1, Math.max(0, (room - weight) / into.adaptWeight));
    into.adapt = into.adapt.map((value, index) => value * keep + (unit[index] ?? 0) * weight);
    into.adaptWeight = into.adaptWeight * keep + weight;
    into.unit = normalised(into.base.map((value, index) => value + (into.adapt[index] ?? 0)));
  }

  /** The mean voice of the `other` windows of the last minute that are not an ignored voice (none: nothing to tell it by). */
  private rejectedVoice(nowMs: number, openedAt?: number): Float32Array[] {
    const recent = this.unignoredSince(nowMs, openedAt);
    const unit = weightedMean(recent.map(each => ({ vector: each.embedding, weight: each.seconds })));
    return unit === undefined ? [] : [normalised(unit)];
  }

  /**
   * The `other` windows of the last `askWindowMs` before `nowMs`; while a question is open (or being answered: `openedAt`) the minute
   * counts back from when it opened, so the voice it asked about is kept for as long as it waits.
   */
  private rejectedSince(nowMs: number, openedAt: number | undefined = this.askedAtMs): RejectedWindow[] {
    const from = Math.min(nowMs, openedAt ?? nowMs) - this.t.askWindowMs;
    return this.rejectedWindows.filter(each => each.atMs >= from);
  }

  /** {@link rejectedSince} without the windows of a voice the person said to ignore. */
  private unignoredSince(nowMs: number, openedAt?: number): RejectedWindow[] {
    return this.rejectedSince(nowMs, openedAt).filter(
      each => !this.ignored.some(voice => cosine(voice, each.embedding) >= this.t.thrownScore),
    );
  }

  private nearest(unit: Float32Array): Voiceprint | undefined {
    return this.voiceprints.reduce<Voiceprint | undefined>(
      (top, each) => (top === undefined || cosine(each.unit, unit) > cosine(top.unit, unit) ? each : top),
      undefined,
    );
  }

  private best(unit: Float32Array): number {
    return this.voiceprints.reduce((top, voiceprint) => Math.max(top, cosine(voiceprint.unit, unit)), -1);
  }

  private thrownScore(unit: Float32Array): number {
    return this.thrown.reduce((top, each) => Math.max(top, cosine(each, unit)), -1);
  }
}
