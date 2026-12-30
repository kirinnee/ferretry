/**
 * TINYASR'S C API AS THE SPEECH WORKER SEES IT: the few calls of `tinyasr.h` it makes, as plain functions over an opaque handle. The real one
 * drives the library over Bun FFI (`worker/tiny-ffi.ts`); a suite hands the core a fake.
 */
export interface TinyCPort {
  /** Loads one model and the voice finder from memory (both unpacked). Throws the library's own message. */
  load(model: Uint8Array, finder: Uint8Array): object;
  setThreads(handle: object, threads: number): void;
  /** Turns a whole take into words: every piece's JSON (a list of `{text, start, end}`, seconds). Throws the library's own message. */
  hear(handle: object, samples: Float32Array, language: string, search: number): readonly string[];
  free(handle: object): void;
}
export type TinyOpener = (libPath: string) => TinyCPort;
