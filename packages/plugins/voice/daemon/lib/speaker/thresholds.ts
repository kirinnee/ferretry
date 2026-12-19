/**
 * EVERY NUMBER THE SPEAKER LOCK DECIDES WITH, in one place, so the rig gate (PR D) can retune them by editing this file.
 *
 * THE LOCK JUDGES WINDOWS, NOT TURNS. A TV that never stops keeps the voice detector's turn open, so the owner and the TV (or a
 * second person) merge into ONE turn whose mean embedding passes. Each 1.5 s window of an open turn is therefore scored on its own
 * and labelled `me`, `other` or `unsure`; an `unsure` window takes its neighbours' label; and what the person said is the words
 * that fall in `me` windows.
 *
 * Where the starting values come from: the gate's first numbers with the real stream, Parakeet and TitaNet on LibriSpeech with a
 * room simulation: the other voices' best window scored 0.35 (a TV at -12 dB 0.32), the owner's 1 s windows scored at least 0.45
 * at the 5th percentile and 0.48 at the lowest for 2.5 s. The bars sit between them.
 */
export interface SpeakerThresholds {
  /** Seconds of window audio embedded before the lock leaves `learning` (those windows are the caller by definition). */
  readonly enrolSeconds: number;
  /** A window scoring at least this is `me` ... */
  readonly meScore: number;
  /** ... one scoring under this is `other`; between the two it is `unsure`. */
  readonly otherScore: number;
  /** An `unsure` window with no `me` or `other` neighbour at all is decided at this bar (the old whole-turn accept bar). */
  readonly loneScore: number;
  /** A turn of at least this much speech is judged by its windows; a shorter one ("yeah", "stop") by the short-turn rules. */
  readonly longSeconds: number;
  /** A short turn is accepted on its score alone when it is at least this strong. */
  readonly shortStrongScore: number;
  /**
   * A BARE STOP the lock is unsure of (or one dropped over the reply) is the caller's only when its best window scores at least this. Measured:
   * the enrolled voice's short stops scored 0.42-0.45 (6 of 8 on the 574b rig; the first lost stop scored 0.43); other voices topped at 0.35 and a TV at 0.32.
   * Its own number, so it retunes alone (`voice.stream.bare_stop` logs every score).
   */
  readonly bareStopScore: number;
  /** A short turn within this long after the last accepted turn ended is accepted (a "yeah" in the middle of talking). */
  readonly shortGraceMs: number;
  /**
   * The voiceprint adapts only from `me` windows scoring at least this, and only from a turn that had no `other` and no `unsure`
   * window: owner-over-TV windows have a median near 0.51, and a print that adapted from mixed turns is how a TV got in ...
   */
  readonly updateScore: number;
  /** ... and whatever it adapts, the enrolment stays at least this share of the print (so one call cannot move it far). */
  readonly enrolShareMin: number;
  /** The span rejected turns and `other` window-seconds are counted in, and that an `admit` takes its voiceprint from. */
  readonly askWindowMs: number;
  /** Turns dropped as `other` inside the span that open the question ... */
  readonly askTurns: number;
  /** ... or this many seconds of `other` windows. */
  readonly askSeconds: number;
  /** After `me`, a window scoring at least this against the voiceprint thrown away is that voice again (the TV): not learned from. */
  readonly thrownScore: number;
  /** The most voiceprints held (the caller's and the voices let in); the question is not asked when they are full. */
  readonly voiceprintsMax: number;
  /**
   * STAGE 2, once per locked turn (cuts lookalike voices that pass window by window): the turn's `me` windows are embedded as ONE
   * stretch of audio and compared with the CURRENT print (the one the windows are judged against). A stretch of at least `stageTwoLongSeconds` must score
   * `stageTwoLongScore`; one of at least `stageTwoMidSeconds` must score `stageTwoMidScore`; a shorter one is judged by the
   * short-turn rules. The embed is of the last `stageTwoMaxSeconds` of the stretch at most (a TitaNet embed grows with length).
   */
  readonly stageTwoLongSeconds: number;
  readonly stageTwoLongScore: number;
  readonly stageTwoMidSeconds: number;
  readonly stageTwoMidScore: number;
  readonly stageTwoMaxSeconds: number;
  /**
   * RE-LEARNING after `me` (the TV talked first, so the print was the TV's): a window counts (is learned, and its words may be
   * sent) when it is at least `relearnLoudAnyDb` above the median level of the windows that matched the voice thrown away (the TV
   * that enrolled first) in the last `roomWindowMs`, WHATEVER its cosine to the thrown prints (but under `relearnThrownSame`: that is the thrown voice itself), or at least `relearnLoudDb` above
   * it AND under `thrownScore` to every thrown print. The `other` windows are never the reference. With none of that voice in
   * that span there is no loudness rule (a window counts unless it matches a thrown print).
   */
  readonly relearnLoudDb: number;
  readonly relearnLoudAnyDb: number;
  /** A window at least this alike a thrown print is that voice again: it never counts, whatever its loudness. */
  readonly relearnThrownSame: number;
  readonly roomWindowMs: number;
  /** After any answer the question is not asked again for this long. */
  readonly askCooldownMs: number;
}

/** A re-learned window this much over the room (dB of window RMS) counts if it is also under `thrownScore` to every thrown print: loudness keeps the TV out. */
export const RELEARN_LOUD_DB = 3;
/** A re-learned window this much over the room counts WHATEVER its cosine to the thrown prints: the owner and the TV voice can be lookalikes (measured: 30% of the owner's windows scored >= .40). */
export const RELEARN_LOUD_ANY_DB = 6;
/** A window this alike a thrown print IS the thrown voice (a loud ad or scene on the TV): never counted, however loud (owner p95 .53-.60, the TV's own windows p95 .69-.74). */
export const RELEARN_THROWN_SAME = 0.65;
/** No new question for this long after any answer. */
export const ASK_COOLDOWN_MS = 120_000;

export const SPEAKER_THRESHOLDS: SpeakerThresholds = {
  enrolSeconds: 3,
  meScore: 0.4,
  otherScore: 0.36,
  loneScore: 0.33,
  longSeconds: 1,
  shortStrongScore: 0.45,
  bareStopScore: 0.4,
  shortGraceMs: 8_000,
  updateScore: 0.65,
  enrolShareMin: 0.5,
  askWindowMs: 60_000,
  askTurns: 2,
  askSeconds: 4,
  thrownScore: 0.4,
  voiceprintsMax: 4,
  stageTwoLongSeconds: 3,
  stageTwoLongScore: 0.46,
  stageTwoMidSeconds: 1.5,
  stageTwoMidScore: 0.42,
  stageTwoMaxSeconds: 6,
  relearnLoudDb: RELEARN_LOUD_DB,
  relearnLoudAnyDb: RELEARN_LOUD_ANY_DB,
  relearnThrownSame: RELEARN_THROWN_SAME,
  roomWindowMs: 60_000,
  askCooldownMs: ASK_COOLDOWN_MS,
};

/**
 * How an open turn's audio is cut into windows while the person talks (measured, one thread: about 21 ms per 1.5 s window, so one
 * embed in flight keeps up with a window every 0.75 s with room to spare).
 */
export interface EmbeddingWindows {
  readonly windowSeconds: number;
  /** A window starts this long after the one before it (they overlap by `windowSeconds - hopSeconds`). */
  readonly hopSeconds: number;
  /** At the end of a turn, audio no window has covered yet is given a last window (the end of the turn) when it is this long. */
  readonly tailSeconds: number;
  /** A turn with less audio than this is not embedded at all (the embedder refuses so little): it is heard as unlocked, not failed. */
  readonly minSeconds: number;
}

export const EMBEDDING_WINDOWS: EmbeddingWindows = {
  windowSeconds: 1.5,
  hopSeconds: 0.75,
  tailSeconds: 0.3,
  minSeconds: 0.3,
};

/**
 * How long the end of a turn waits for the windows still to embed (the stream's own deadline style, like the decode's). Past it the
 * turn is heard as unlocked and counts as an embed failure: a stuck embed or a model load that never ends cannot hold the stream in
 * `working`. Measured embeds take about 21 ms a window, so this is two orders of magnitude of room.
 */
export const EMBED_REST_BUDGET_MS = 1_500;
