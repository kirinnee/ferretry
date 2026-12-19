/**
 * GOOGLE'S C API, AS THE SPEECH CHILD SEES IT: the five calls of MediaPipe's `AudioTranscriber` (`libmediapipe`), as plain
 * functions over an opaque handle. The real one drives the library over Bun FFI (`worker/google-ffi.ts`); a suite hands
 * the worker a fake, so the stream's rules are proved with no library, and a fault is a thrown error here, never a crash.
 *
 * One handle is ONE stream at a time: `finish` ends the stream and the next `transcribe` starts a new one.
 */

/** One piece of what the transcriber heard: `final` words are settled, the others are a draft the next call may rewrite. */
export interface GoogleSegment {
  readonly text: string;
  readonly final: boolean;
}

export interface GoogleCPort {
  /** Loads the model and starts the transcriber with interim results on. Throws the library's own message. */
  create(modelPath: string): object;
  /** Runs the model once on nothing, so the first real call is not the one that pays for it. */
  prewarm(handle: object): void;
  /** Gives the transcriber the next audio (16 kHz mono, [-1, 1]); answers whatever it settled or drafted. */
  transcribe(handle: object, samples: Float32Array): readonly GoogleSegment[];
  /** Flushes what it still holds and ends the stream. */
  finish(handle: object): readonly GoogleSegment[];
  close(handle: object): void;
}

/** What loading the library alone says: it is there and exports what the engine calls (the install's probe). */
export type GoogleProbe = (libPath: string) => void;
