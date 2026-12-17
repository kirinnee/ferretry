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
 * Where the lock is in this call:
 *  - `learning`: no voiceprint yet; turns are accepted while the first seconds of voiced speech are learned;
 *  - `locked`: a voiceprint is held, and every turn is matched against it;
 *  - `off`: the person turned it off (or the stream is not a chat);
 *  - `unavailable`: this machine cannot run it (no native engine, or the model would not load): every turn is heard, as before
 *    the lock existed, and the page says so ONCE.
 */
export const SpeakerLockStateSchema = z.enum(['learning', 'locked', 'off', 'unavailable']);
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

/** The `speaker` key of a snapshot (only to a page that sent `speaker` in its start record). */
export const SpeakerSnapshotSchema = z.strictObject({
  lock: SpeakerLockStateSchema,
  /** The verdict on the snapshot's `turn`; absent while it is not known. */
  verdict: SpeakerVerdictSchema.optional(),
  /** An open question ({@link SPEAKER_ASK_SENTENCE}): its id, which the answer echoes. Absent when none is open. */
  ask: z.number().int().nonnegative().max(SPEAKER_ASK_MAX).optional(),
});
export type SpeakerSnapshot = z.infer<typeof SpeakerSnapshotSchema>;

/** Why a turn was not sent (`TurnOutcome.code` of a `dropped` turn): another voice, or too short to tell and not allowed through. */
export const SPEAKER_DROP_CODES = { other: 'other_speaker', unsure: 'speaker_unsure' } as const;
export type SpeakerDropCode = (typeof SPEAKER_DROP_CODES)[keyof typeof SPEAKER_DROP_CODES];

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

/** Whether this machine can make voiceprints, and if not, the one sentence voice mode says about it. */
export type SpeakerAvailability = { readonly ok: true } | { readonly ok: false; readonly sentence: string };

/**
 * THE MACHINE'S SPEAKER EMBEDDER (TitaNet-small on the native sherpa-onnx engine, in a thread of its own beside speech-to-text):
 * a stretch of 16 kHz mono samples in [-1, 1] becomes an L2-normalised vector, so the cosine of two is their dot product. It loads
 * on first use and unloads when idle. An embedding is never written anywhere; an error never carries audio.
 */
export interface SpeakerEmbedder {
  /** Loads if needed and says whether embedding works here (no native build, model missing or refused, load failed: not ok). */
  available(): Promise<SpeakerAvailability>;
  /** The voice in `samples`, as a unit vector. Rejects when {@link available} would say not ok. */
  embed(samples: Float32Array): Promise<Float32Array>;
}
