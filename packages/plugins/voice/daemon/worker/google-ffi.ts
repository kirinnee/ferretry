/**
 * THE REAL C PORT: Google's `libmediapipe`, loaded BY ABSOLUTE PATH (the file Install verified) over Bun FFI. It is not imported, so
 * nothing of it is in the compiled `fyd`, and it runs only in the speech child, so a fault inside it ends that child and not
 * the daemon. The struct layouts are those of `mediapipe/tasks/c/audio/audio_transcriber/audio_transcriber.h` at the pinned
 * wheel (1.2.3): the options are 112 bytes (base options 80, then the sample rate, the interim flag, the architecture, a prompt and a cache
 * folder), a result is `{ segments, count }` and a segment 32 bytes (`transcript`, `is_final`, two timestamps).
 */
import { CString, dlopen, FFIType, ptr, read } from 'bun:ffi';
import type { GoogleCPort, GoogleProbe, GoogleSegment } from '../lib/google/port.ts';

const SYMBOLS = {
  MpAudioTranscriberCreate: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  MpAudioTranscriberTranscribe: {
    args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.bool, FFIType.ptr, FFIType.ptr],
    returns: FFIType.i32,
  },
  MpAudioTranscriberFinishStream: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  MpAudioTranscriberPrewarm: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  MpAudioTranscriberCloseResult: { args: [FFIType.ptr], returns: FFIType.void },
  MpAudioTranscriberClose: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  MpErrorFree: { args: [FFIType.ptr], returns: FFIType.void },
} as const;

const OPTIONS_BYTES = 112;
const SEGMENT_BYTES = 32;
const SAMPLE_RATE_HZ = 16_000;
/** The architecture the Parakeet bundle was built for (`MP_AUDIO_TRANSCRIBER_MODEL_ARCHITECTURE_OMNI`). */
const ARCHITECTURE_OMNI = 1;
const MAX_ERROR_CHARS = 300;

/**
 * Opens the library and checks it has every call the engine makes. Throws the loader's own message.
 *
 * IT IS NEVER CLOSED. The library registers a clean-up function for each thread that touches it (`pthread_key_create`); closing it unmaps
 * that function, and the end of this thread then jumps into memory that is gone and takes the whole voice host with it (SIGSEGV, 6 of
 * 6). Left open it costs its mapping until the host ends, which it does when nothing uses it.
 */
export const probeLibrary = ((
  libPath: string,
  open: (path: string, symbols: typeof SYMBOLS) => { close(): void } = dlopen,
) => {
  open(libPath, SYMBOLS);
}) satisfies GoogleProbe;

/** The C port over the library at `libPath`. Throws the loader's own message when it will not load. */
export function openLibrary(libPath: string): GoogleCPort {
  const lib = dlopen(libPath, SYMBOLS).symbols;
  const error = new BigUint64Array(1);
  const result = new Uint8Array(16);

  const check = (status: number): void => {
    if (status === 0) return;
    const at = error[0] ?? 0n;
    let message = '';
    if (at !== 0n) {
      message = new CString(Number(at) as never).toString();
      lib.MpErrorFree(Number(at) as never);
      error[0] = 0n;
    }
    throw new Error(
      `the speech library answered ${status}${message === '' ? '' : `: ${message.slice(0, MAX_ERROR_CHARS)}`}`,
    );
  };
  const segmentsOf = (): GoogleSegment[] => {
    const view = new DataView(result.buffer);
    const first = Number(view.getBigUint64(0, true));
    const count = view.getUint32(8, true);
    const out: GoogleSegment[] = [];
    for (let index = 0; index < count; index += 1) {
      const text = new CString(read.ptr(first as never, index * SEGMENT_BYTES) as never).toString();
      out.push({ text, final: read.u8(first as never, index * SEGMENT_BYTES + 8) !== 0 });
    }
    lib.MpAudioTranscriberCloseResult(ptr(result));
    result.fill(0);
    return out;
  };
  const handleOf = (handle: object): number => (handle as { at: number }).at;

  return {
    create(modelPath) {
      const options = new Uint8Array(OPTIONS_BYTES);
      const view = new DataView(options.buffer);
      const path = Buffer.from(`${modelPath}\0`);
      view.setBigUint64(16, BigInt(ptr(path)), true); // base options: the model's path
      view.setInt32(24, -1, true); // base options: no file descriptor
      view.setInt32(28, 0, true); // base options: the CPU delegate
      view.setInt32(80, SAMPLE_RATE_HZ, true);
      view.setUint8(84, 1); // interim results
      view.setInt32(88, ARCHITECTURE_OMNI, true);
      const handle = new BigUint64Array(1);
      check(lib.MpAudioTranscriberCreate(ptr(options), ptr(handle), ptr(error)));
      return { at: Number(handle[0]) };
    },
    prewarm: handle => check(lib.MpAudioTranscriberPrewarm(handleOf(handle) as never, ptr(error))),
    transcribe(handle, samples) {
      check(
        lib.MpAudioTranscriberTranscribe(
          handleOf(handle) as never,
          ptr(samples),
          samples.length,
          false,
          ptr(result),
          ptr(error),
        ),
      );
      return segmentsOf();
    },
    finish(handle) {
      check(lib.MpAudioTranscriberFinishStream(handleOf(handle) as never, ptr(result), ptr(error)));
      return segmentsOf();
    },
    close: handle => check(lib.MpAudioTranscriberClose(handleOf(handle) as never, ptr(error))),
  };
}
