/**
 * What the daemon and Google's speech child say to each other: one request, one reply by `id`, like the sherpa engine's.
 * Audio moves as a Float32Array in the frame's binary part. A failure carries a sentence only, never audio and never words
 * (the words a person said ride only in a `push` or `finish` ANSWER).
 */

export type GoogleRequest =
  /** Loads the library alone (no model): can this machine run it at all, before the model is downloaded. */
  | { readonly id: number; readonly kind: 'probe'; readonly lib: string }
  /** Loads the library and the model and prewarms. */
  | { readonly id: number; readonly kind: 'load'; readonly lib: string; readonly model: string }
  /** The next audio of the open turn (16 kHz mono). A turn starts with its first push. */
  | { readonly id: number; readonly kind: 'push'; readonly samples: Float32Array }
  /** Ends the turn and answers all its words. */
  | { readonly id: number; readonly kind: 'finish' }
  /** Gives the open turn up: what the transcriber still holds is flushed and thrown away. */
  | { readonly id: number; readonly kind: 'reset' }
  | { readonly id: number; readonly kind: 'release' };

export type GoogleCall = GoogleRequest extends infer R ? (R extends unknown ? Omit<R, 'id'> : never) : never;

type GoogleAnswer =
  | { readonly kind: 'probe' }
  | { readonly kind: 'load'; readonly loadMs: number; readonly memoryMb: number }
  /** `words` is everything heard so far in this turn (settled and draft), or `undefined` when nothing changed. */
  | { readonly kind: 'push'; readonly words?: string }
  | { readonly kind: 'finish'; readonly text: string; readonly decodeMs: number }
  | { readonly kind: 'reset' }
  | { readonly kind: 'release' };

export type GoogleReply =
  | ({ readonly id: number; readonly ok: true } & GoogleAnswer)
  | { readonly id: number; readonly ok: false; readonly sentence: string };
