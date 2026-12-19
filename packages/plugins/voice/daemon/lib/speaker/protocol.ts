import type { RequestThread } from '../engine/ports.ts';
import type { PinnedFile } from '../engine/protocol.ts';

/**
 * What the daemon and the speaker worker (in the voice host) say to each other. Audio moves as a transferred buffer; the model is
 * never sent: the worker is told its path and pin and reads it itself, hashing the bytes it reads (`worker/pinned.ts`).
 */
export type SpeakerRequest =
  | {
      readonly id: number;
      readonly kind: 'load';
      /** The native addon's path; its two libraries sit beside it. */
      readonly addon: string;
      readonly threads: number;
      readonly model: PinnedFile;
    }
  /** Lets go of the native handles and runs the collector until their finalizers have freed them (see `collectNative`). */
  | { readonly id: number; readonly kind: 'release' }
  | { readonly id: number; readonly kind: 'embed'; readonly samples: Float32Array };

/** A request before the thread numbers it. */
export type SpeakerCall = SpeakerRequest extends infer R ? (R extends unknown ? Omit<R, 'id'> : never) : never;

type SpeakerAnswer =
  | { readonly kind: 'load'; readonly loadMs: number; readonly dim: number }
  | { readonly kind: 'release' }
  | { readonly kind: 'embed'; readonly embedding: Float32Array; readonly embedMs: number };

/** One reply per request, by `id`. A failure carries a sentence only: never audio. */
export type SpeakerReply =
  | ({ readonly id: number; readonly ok: true } & SpeakerAnswer)
  | { readonly id: number; readonly ok: false; readonly sentence: string };

/** The model hears 16 kHz mono and nothing else. */
export const SPEAKER_SAMPLE_RATE = 16_000;

/** The least audio worth embedding: a voiceprint of less is noise (0.3 s). A caller judges "too short to tell" itself; this only bounds the model. */
export const SPEAKER_MIN_SAMPLES = 4_800;

/** The most one call embeds: 30 s of audio, so a confused caller cannot hold the thread. */
export const SPEAKER_MAX_SAMPLES = 30 * SPEAKER_SAMPLE_RATE;

/** One running speaker thread, as the embedder drives it. */
export type SpeakerThread = RequestThread<SpeakerCall, SpeakerReply & { readonly ok: true }>;
