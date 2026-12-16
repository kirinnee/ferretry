/**
 * EVERY NUMBER THE SPEAKER LOCK DECIDES WITH, in one place, so the rig gate (PR D) can retune them by editing this file.
 *
 * Where the starting values come from: the lead's LibriSpeech measurements with TitaNet-small (cosine between an utterance and the
 * speaker's voiceprint): the equal-error threshold is about 0.37 overall and moves with the length of the utterance (0.33 at 1 s,
 * 0.38 at 1.5 s, 0.41 at 2.5 s). The accept bar starts at the 1 s value, the lowest, because a wrongly dropped turn of the
 * person costs more than a TV turn let through (the TV's next turns are dropped, and a run of them asks).
 */
export interface SpeakerThresholds {
  /** Seconds of turn audio embedded before the lock leaves `learning` (those turns are the caller by definition). */
  readonly enrolSeconds: number;
  /** An utterance of at least {@link longSeconds} is accepted when its score is at least this. */
  readonly acceptScore: number;
  /** The shortest utterance judged on its score alone; shorter ones follow the short-turn rules. */
  readonly longSeconds: number;
  /** A short utterance is accepted on its score alone when it is at least this strong. */
  readonly shortStrongScore: number;
  /** A short utterance within this long after the last accepted turn ended is accepted (a "yeah" in the middle of talking). */
  readonly shortGraceMs: number;
  /** The voiceprint adapts only from turns at least this long ... */
  readonly updateSeconds: number;
  /** ... that score at least this ... */
  readonly updateScore: number;
  /** ... and its total weight never passes this many seconds, so it keeps adapting. */
  readonly weightCapSeconds: number;
  /** The window rejected turns are counted in, and that an `admit` takes its voiceprint from. */
  readonly askWindowMs: number;
  /** Rejected turns inside the window that open the question ... */
  readonly askTurns: number;
  /** ... or this many seconds of rejected speech. */
  readonly askSeconds: number;
  /** After `me`, a turn that scores at least this against the voiceprint thrown away is that voice again (the TV): not learned from. */
  readonly thrownScore: number;
  /** The most voiceprints held (the caller's and the voices let in); the question is not asked when they are full. */
  readonly voiceprintsMax: number;
}

export const SPEAKER_THRESHOLDS: SpeakerThresholds = {
  enrolSeconds: 3,
  acceptScore: 0.33,
  longSeconds: 1,
  shortStrongScore: 0.45,
  shortGraceMs: 8_000,
  updateSeconds: 1.5,
  updateScore: 0.5,
  weightCapSeconds: 30,
  askWindowMs: 60_000,
  askTurns: 2,
  askSeconds: 4,
  thrownScore: 0.5,
  voiceprintsMax: 4,
};

/**
 * How a turn's audio is cut for embedding, so the end of a turn waits for almost nothing (measured, one thread: 15 ms per 1 s of
 * audio, 31 ms per 2.5 s, 49 ms per 4 s).
 */
export interface EmbeddingWindows {
  /** While a turn is open, audio is embedded in windows of about this many seconds. */
  readonly windowSeconds: number;
  /**
   * The first window is cut as soon as this much audio is heard, so barge-in has a verdict early. It is 1 s of speech plus the
   * 0.3 s the stream keeps on each side of the voice.
   */
  readonly earlySeconds: number;
  /** A remainder shorter than this is not embedded alone: the last {@link tailSeconds} are, overlapping what was already embedded. */
  readonly remainderSeconds: number;
  readonly tailSeconds: number;
}

export const EMBEDDING_WINDOWS: EmbeddingWindows = {
  windowSeconds: 3,
  earlySeconds: 1.6,
  remainderSeconds: 1,
  tailSeconds: 1.5,
};
