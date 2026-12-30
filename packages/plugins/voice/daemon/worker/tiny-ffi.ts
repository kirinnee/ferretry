/**
 * THE REAL C PORT OF TINYASR: our own build of it, loaded BY ABSOLUTE PATH (the file whose SHA-256 was just looked at) over Bun FFI. It runs in the
 * voice host alone, so a fault inside it ends that program and not the daemon. It is told no path and opens no file: models and sound are handed over
 * from memory. The calls are those of `include/tinyasr.h` at the pinned commit; it is never closed (a library that is unmapped under its own
 * threads takes the program with it).
 */
import { CString, dlopen, FFIType, ptr } from 'bun:ffi';
import type { TinyCPort, TinyOpener } from '../lib/tiny/port.ts';

const { ptr: P, u64: N, u32: U, void: V } = FFIType;
const SYMBOLS = {
  tinyasr_load: { args: [P, N, P, N, P, N], returns: P },
  tinyasr_set_threads: { args: [P, U], returns: V },
  tinyasr_file_new: { args: [P, P, U, P, N], returns: P },
  tinyasr_file_push: { args: [P, P, N], returns: V },
  tinyasr_file_finish: { args: [P], returns: V },
  tinyasr_file_next: { args: [P], returns: P },
  tinyasr_file_free: { args: [P], returns: V },
  tinyasr_free: { args: [P], returns: V },
} as const;
const ERROR_BYTES = 512;
/** One second at a time, and what is ready is taken in between: the library then keeps a few seconds and not the whole take. */
const PUSH_SAMPLES = 16_000;

type Library = { readonly symbols: Record<keyof typeof SYMBOLS, (...args: unknown[]) => unknown> };
type Open = (path: string, symbols: typeof SYMBOLS) => Library;

export function openTinyWith(open: Open, textAt: (at: unknown) => string): TinyOpener {
  return libPath => {
    const lib = open(libPath, SYMBOLS).symbols;
    const error = new Uint8Array(ERROR_BYTES);
    const refused = (what: string): Error => {
      const end = error.indexOf(0);
      const said = new TextDecoder().decode(error.subarray(0, end === -1 ? ERROR_BYTES : end));
      return new Error(`${what}${said === '' ? '' : `: ${said.slice(0, 300)}`}`);
    };
    const none = (at: unknown): boolean => at === null || at === undefined || Number(at) === 0;
    const atOf = (handle: object): unknown => (handle as { at: unknown }).at;
    return {
      load(model, finder) {
        error.fill(0);
        const at = lib.tinyasr_load(ptr(model), model.length, ptr(finder), finder.length, ptr(error), ERROR_BYTES);
        if (none(at)) throw refused('TinyASR would not take its model');
        return { at };
      },
      setThreads: (handle, threads) => void lib.tinyasr_set_threads(atOf(handle), threads),
      hear(handle, samples, language, search) {
        error.fill(0);
        const name = new TextEncoder().encode(`${language}\0`);
        const take = lib.tinyasr_file_new(atOf(handle), ptr(name), search, ptr(error), ERROR_BYTES);
        if (none(take)) throw refused('TinyASR would not begin');
        try {
          const answers: string[] = [];
          const collect = (): void => {
            for (let at = lib.tinyasr_file_next(take); !none(at); at = lib.tinyasr_file_next(take))
              answers.push(textAt(at));
          };
          for (let from = 0; from < samples.length; from += PUSH_SAMPLES) {
            // A copy of its own: the library reads from the pointer, and a view's pointer is only as good as its buffer.
            const part = samples.slice(from, from + PUSH_SAMPLES);
            lib.tinyasr_file_push(take, ptr(part), part.length);
            collect();
          }
          lib.tinyasr_file_finish(take);
          collect();
          return answers;
        } finally {
          lib.tinyasr_file_free(take);
        }
      },
      free: handle => void lib.tinyasr_free(atOf(handle)),
    } satisfies TinyCPort;
  };
}

/** The C port over the library at `libPath`. Throws the loader's own message when it will not load. */
export const openTiny: TinyOpener = openTinyWith(dlopen as unknown as Open, at =>
  new CString(at as never).toString(),
);
