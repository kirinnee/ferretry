import { z } from 'zod';

/**
 * SPEAKER LOCK (owner order 2026-12-15: "Build speaker recognition into voice mode"). A voice-mode call locks onto whoever
 * starts it: the machine learns that voice from the first seconds of voiced speech AFTER Talk, and a turn spoken by any other voice (a
 * second person, a video playing in the room) is dropped, never sent as the person's turn. When someone new keeps talking, voice
 * mode ASKS instead of dropping them silently. The voiceprint lives in the machine's memory for the call only: never written to
 * disk, gone when the stream ends.
 *
 * This file is the WIRE between the page and the machine; the matcher is `daemon/lib/speaker/`, and the page's half is
 * `app/lib/voice-mode/`. Every field is OPTIONAL and additive: a page that does not send `speaker` in its start record gets no
 * `speaker` key in a snapshot (an older page refuses a snapshot key it does not know), though the lock still runs.
 */

/** What a chat stream asks for in its start record: the lock on (the default when absent) or off (Settings › Voice mode). */
export const SpeakerLockRequestSchema = z.enum(['on', 'off']);
export type SpeakerLockRequest = z.infer<typeof SpeakerLockRequestSchema>;

/**
 * HOW STRICT the lock is (Settings › Voice mode, and the small lock during a call): `normal` is the lock as it has always been. The
 * bars of each level are the machine's (`daemon/lib/speaker/levels.ts`); the wire carries only the name. A start record carries it
 * only when it is not `normal` (a machine that does not know the key refuses the whole start record), and a {@link LevelFrameSchema}
 * frame changes it during a call. Both are safe to send because these schemas are inside the voice contract hash: a page and a
 * machine of other releases never open a stream to each other (the app blocks the plugin as "different"), so a page that has levels only
 * ever talks to a machine that has them (`tests/unit/contract/stream-version-guard.test.ts`).
 */
export const SpeakerLevelSchema = z.enum(['loose', 'normal', 'strict']);
export type SpeakerLevel = z.infer<typeof SpeakerLevelSchema>;

/** "Count this level from now on", as a text frame of the stream's one fixed size. Accepted whether or not the stream has the reply voice. */
export const LevelFrameSchema = z.strictObject({ t: z.literal('level'), level: SpeakerLevelSchema });
export type LevelFrame = z.infer<typeof LevelFrameSchema>;

/**
 * Where the lock is in this call:
 *  - `learning`: no voiceprint yet; turns are accepted while the first seconds of voiced speech are learned;
 *  - `locked`: a voiceprint is held, and every turn is matched against it;
 *  - `off`: the person turned it off (or the stream is not a chat);
 *  - `unavailable`: this machine cannot run it (no native engine, or the model would not load): every turn is heard, as before
 *    the lock existed, and the page says so ONCE;
 *  - `coming`: its model is still being downloaded: every turn is heard until it is here, and the lock then joins the running call
 *    between two turns (`learning`, or `locked` when a voiceprint was kept), never inside one;
 *  - `failed`: that download failed: every turn of this call is heard, and a later use tries it again.
 */
export const SpeakerLockStateSchema = z.enum(['learning', 'locked', 'off', 'unavailable', 'coming', 'failed']);
export type SpeakerLockState = z.infer<typeof SpeakerLockStateSchema>;

/**
 * Whose voice the snapshot's turn is: `me` (the caller, or a voice the person let in), `other`, or `unsure` (too little audio to
 * judge, e.g. a bare "yeah"). Early while the turn is open (from its first second or so of speech: what barge-in reads) and final
 * once it is over.
 */
export const SpeakerVerdictSchema = z.enum(['me', 'other', 'unsure']);
export type SpeakerVerdict = z.infer<typeof SpeakerVerdictSchema>;

/** The largest question id: the machine counts its questions up from 0 within one stream. */
export const SPEAKER_ASK_MAX = 1_000;

/** The most turns the lock dropped that the machine keeps (in memory, for the call only) so "That was me" can still send one. */
export const SPEAKER_CLAIM_KEPT = 3;

/**
 * What a claim that cannot send is told as: a fixed code, never a sentence. `claim_expired`: the machine no longer holds that turn
 * (too old, never dropped by the lock, or not heard on this stream).
 */
export const SPEAKER_CLAIM_CODES = { expired: 'claim_expired' } as const;

/**
 * How a claim ("That was me", below) ended, in a turn outcome's own shape and words: `sent` with the turn's usual send id; `dropped` with
 * {@link SPEAKER_CLAIM_CODES} when the machine no longer holds the turn; `failed` with the send's code when the ferret could not be
 * handed the words. It rides the `speaker` key (a claim is the speaker lock's), NOT `last`: `last` is the newest turn's outcome, and
 * a claim settles an OLDER turn, so putting it there would make the page think the newest turn were still open.
 */
export const ClaimOutcomeSchema = z.strictObject({
  turn: z.number().int().nonnegative(),
  outcome: z.enum(['sent', 'dropped', 'failed']),
  sendId: z.string().min(1).max(160).optional(),
  code: z.string().min(1).max(64).optional(),
});
export type ClaimOutcome = z.infer<typeof ClaimOutcomeSchema>;

/**
 * How long a claim's result rides the snapshot after it settles. A result is shown to the page, not kept: the key shares the 510 byte
 * slot of link class A with the live words, the last outcome and the reply audio, so a result that stayed for the whole stream
 * (the way the newest turn's `last` stays) would push the words out of it. A few downlink units (200 ms each) are enough for the page
 * to see it, and a repeated tap settles it again.
 */
export const SPEAKER_CLAIM_SHOWN_MS = 2_000;

/** The most claim results a snapshot carries (the newest: with two, class A had 27 of its 142 characters of live words left beside the reply audio). */
export const SPEAKER_CLAIMS_MAX = 1;

/** The `speaker` key of a snapshot (only to a page that sent `speaker` in its start record). */
export const SpeakerSnapshotSchema = z.strictObject({
  lock: SpeakerLockStateSchema,
  /** The verdict on the snapshot's `turn`; absent while it is not known. */
  verdict: SpeakerVerdictSchema.optional(),
  /** An open question ({@link SPEAKER_ASK_SENTENCE}): its id, which the answer echoes. Absent when none is open. */
  ask: z.number().int().nonnegative().max(SPEAKER_ASK_MAX).optional(),
  /** How the person's "That was me" taps ended, newest last; absent until the first tap. */
  claims: z.array(ClaimOutcomeSchema).min(1).max(SPEAKER_CLAIMS_MAX).optional(),
  /**
   * The spoken turn whose WORK stop the machine sent as a send-now (it ended the ferret's active turn): the page then never interrupts
   * the work for that turn (one turn, one interrupt). Present only while that turn is the snapshot's `turn`.
   */
  stoppedNow: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
});
export type SpeakerSnapshot = z.infer<typeof SpeakerSnapshotSchema>;

/** Why a turn was not sent (`TurnOutcome.code` of a `dropped` turn): another voice, or too short to tell and not allowed through. */
export const SPEAKER_DROP_CODES = { other: 'other_speaker', unsure: 'speaker_unsure' } as const;
export type SpeakerDropCode = (typeof SPEAKER_DROP_CODES)[keyof typeof SPEAKER_DROP_CODES];

/**
 * The reply's own words heard back (`TurnOutcome.code` of a `dropped` turn). It is silent unless the outcome says `claimable`: the
 * machine kept the turn's words, so the person may send them with one press. A turn the lock heard only another voice say stays silent.
 */
export const ECHO_DROP_CODE = 'echo';
/** Every reason a turn can show as a chip with "That was me". */
export type NotSentCode = SpeakerDropCode | typeof ECHO_DROP_CODE;

/** What the machine asks (shown, and spoken when the reply voice is the machine's) once someone new has talked for a while. */
export const SPEAKER_ASK_SENTENCE = 'Someone else is talking. Is that you?';

/**
 * What the machine says (in its reply voice, when the stream has one) the moment the person answers `me`: the voiceprint is gone
 * and the next sentence is learned. The page shows it, and speaks it itself when the reply voice is the phone's.
 */
export const SPEAKER_RELEARN_SENTENCE = 'Got it. Say a sentence so I can learn your voice.';

/**
 * The person's answer:
 *  - `me`: it was me. The voiceprint is thrown away and learned again from the person's NEXT turns (lock `learning`): the
 *    dropped turns are never learned from, since a TV that talked first is what made the wrong voiceprint. While it learns again
 *    only a window clearly louder than the room (6 dB over it whatever it sounds like, 3 dB over it when it does not sound like the voice thrown away) is learned and sent ({@link SPEAKER_RELEARN_SENTENCE});
 *  - `admit`: let them in. That voice is a second accepted speaker for the rest of this call, except while the lock is learning (a no-op);
 *  - `ignore`: ignore them. Their turns stay dropped, and the machine does not ask again in this call.
 */
export const SpeakerAnswerSchema = z.enum(['me', 'admit', 'ignore']);
export type SpeakerAnswer = z.infer<typeof SpeakerAnswerSchema>;

/** The answer, as a text frame of the stream's one fixed text-frame size. Accepted whether or not the stream has the reply voice. */
export const SpeakerFrameSchema = z.strictObject({
  t: z.literal('speaker'),
  ask: z.number().int().nonnegative().max(SPEAKER_ASK_MAX),
  answer: SpeakerAnswerSchema,
});
export type SpeakerFrame = z.infer<typeof SpeakerFrameSchema>;

/**
 * "THAT WAS ME" (owner order 2026-12-16): a turn the lock dropped (`other_speaker` or `speaker_unsure`) is shown greyed, and ONE tap
 * sends its words at once as the person's message and teaches the voiceprint that voice as the person's own. The frame names the
 * turn; it carries no words (the machine holds them, in memory only, for the last {@link SPEAKER_CLAIM_KEPT} dropped turns).
 * A text frame of the stream's one fixed size, accepted whether or not the stream has the reply voice.
 */
export const ClaimFrameSchema = z.strictObject({
  t: z.literal('claim'),
  turn: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export type ClaimFrame = z.infer<typeof ClaimFrameSchema>;

/**
 * "I INTERRUPTED THE WORK" (voice mode, one turn = at most one work interrupt): the page interrupted the ferret's work for the words of
 * spoken turn `turn` (speech wins, a stop sentence), so the machine sends that turn's work stop as an ordinary message and never as a
 * send-now. It carries no words. A text frame of the stream's one fixed size; the machine's half of the same rule is the snapshot's `stoppedNow`.
 */
export const InterruptedFrameSchema = z.strictObject({
  t: z.literal('interrupted'),
  turn: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export type InterruptedFrame = z.infer<typeof InterruptedFrameSchema>;

/**
 * Whether this machine can make voiceprints, and if not, the one sentence voice mode says about it. `why` is there only when the
 * model file is all that is missing: `downloading` (it is on its way) or `not_downloaded` (that failed, and is tried again later).
 */
export type SpeakerAvailability =
  | { readonly ok: true }
  | { readonly ok: false; readonly sentence: string; readonly why?: 'downloading' | 'not_downloaded' };

/**
 * THE MACHINE'S SPEAKER EMBEDDER (TitaNet-small on the native sherpa-onnx engine, in a thread of its own beside speech-to-text):
 * a stretch of 16 kHz mono samples in [-1, 1] becomes an L2-normalised vector, so the cosine of two is their dot product. It loads
 * on first use and unloads when idle. An embedding is never written anywhere; an error never carries audio.
 */
export interface SpeakerEmbedder {
  /** Loads if needed and says whether embedding works here (no native build, model missing or refused, load failed: not ok). */
  available(): Promise<SpeakerAvailability>;
  /** Resolves when the running download of the model has ended, however it ended (at once when none runs). Never rejects. */
  settled(): Promise<void>;
  /** The voice in `samples`, as a unit vector. Rejects when {@link available} would say not ok. */
  embed(samples: Float32Array): Promise<Float32Array>;
}
