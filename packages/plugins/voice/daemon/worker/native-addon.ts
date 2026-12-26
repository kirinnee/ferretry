/**
 * THE NATIVE ENGINE, as a worker holds it: sherpa-onnx's Node addon, loaded BY ABSOLUTE PATH from the folder Install put it
 * in (`process.dlopen`; the two libraries it links sit beside it, and its run-path finds them there). It is not imported,
 * so nothing of it is in the compiled `fyd`: a machine that never installs it never has it, and a worker that fails to load
 * it says so in one sentence (the reply and speech engines then run on WebAssembly).
 *
 * Only the raw functions the workers call are typed here. They are the addon's own exports, which sherpa-onnx's JavaScript
 * wrapper (`sherpa-onnx-node`) forwards to unchanged; the version is pinned, so the names cannot move under us.
 *
 * A NIX BUILD NAMES THE C++ LIBRARY. The addon links `libstdc++.so.6` by name, and a program built by Nix looks in no system
 * folder, so there every engine refused with "libstdc++.so.6: cannot open shared object file" and ran on WebAssembly for ever.
 * `nix/ferretry.nix` compiles in the full path of the store's own copy ({@link CXX_RUNTIME}); it is opened here, by this worker
 * alone and before the addon, and the loader then takes the copy that is already open. NOT `LD_LIBRARY_PATH`: every program the
 * daemon starts would inherit it. Any other build names nothing and loads the addon as it always did.
 */
import { dlopen as openLibrary } from 'bun:ffi';

/** An opaque handle the addon returns; only the addon reads it. */
export type Handle = object;

export interface NativeAddon {
  readonly version: string;
  createOfflineTts(config: unknown): Handle;
  getOfflineTtsSampleRate(tts: Handle): number;
  offlineTtsGenerate(
    tts: Handle,
    request: { text: string; sid: number; speed: number },
  ): { samples: Float32Array; sampleRate: number };
  createOfflineRecognizer(config: unknown): Handle;
  createOfflineStream(recognizer: Handle): Handle;
  acceptWaveformOffline(stream: Handle, wave: { sampleRate: number; samples: Float32Array }): void;
  decodeOfflineStream(recognizer: Handle, stream: Handle): void;
  getOfflineStreamResultAsJson(stream: Handle): string;
  /** The keyword spotter's functions (the speech worker's keyword thread). */
  createKeywordSpotter(config: unknown): Handle;
  createKeywordStream(spotter: Handle, keywords: string): Handle;
  isKeywordStreamReady(spotter: Handle, stream: Handle): boolean;
  decodeKeywordStream(spotter: Handle, stream: Handle): void;
  getKeywordResultAsJson(spotter: Handle, stream: Handle): string;
  /** The speaker functions (the speaker worker's): a voiceprint of a stretch of speech. */
  createSpeakerEmbeddingExtractor(config: {
    model: string;
    numThreads: number;
    debug: number;
    provider: string;
  }): Handle;
  speakerEmbeddingExtractorDim(extractor: Handle): number;
  speakerEmbeddingExtractorCreateStream(extractor: Handle): Handle;
  acceptWaveformOnline(stream: Handle, wave: { sampleRate: number; samples: Float32Array }): void;
  inputFinished(stream: Handle): void;
  speakerEmbeddingExtractorComputeEmbedding(
    extractor: Handle,
    stream: Handle,
    enableExternalBuffer: boolean,
  ): Float32Array;
}

/** The full path of `libstdc++.so.6`, a build define of the Linux Nix build alone (`nix/ferretry.nix`); no other build has it. */
declare const __FY_CXX_RUNTIME__: string | undefined;
const CXX_RUNTIME = typeof __FY_CXX_RUNTIME__ === 'undefined' ? undefined : __FY_CXX_RUNTIME__;

/** How a library is opened: the system's loader, unless a suite watches the order. */
export interface AddonLoader {
  /** The C++ library to open first, when this build names one. */
  readonly runtime: string | undefined;
  readonly openRuntime: (path: string) => unknown;
  readonly openAddon: (holder: { exports: unknown }, path: string) => void;
}

const SYSTEM_LOADER: AddonLoader = {
  runtime: CXX_RUNTIME,
  // Bun opens a library only for a function of it: this one is in every libstdc++, and is never called.
  openRuntime: path => openLibrary(path, { __cxa_guard_acquire: { args: ['ptr'], returns: 'i32' } }),
  openAddon: (holder, path) => process.dlopen(holder as NodeJS.Module, path),
};

const loaded = new Map<string, NativeAddon>();
/** The C++ library this worker opened, kept so nothing closes it while the addon uses it. */
const runtimes = new Map<string, unknown>();

/** Opens the C++ library this build names, once per worker. One that will not open leaves the addon to say what it misses. */
function openRuntime(loader: AddonLoader): void {
  if (loader.runtime === undefined || runtimes.has(loader.runtime)) return;
  try {
    runtimes.set(loader.runtime, loader.openRuntime(loader.runtime));
  } catch {
    // The addon's own refusal names the library it could not find: that sentence reaches the log and Settings, as before.
  }
}

/** Loads the addon at `path` once per worker. Throws the loader's own message (a missing library, a wrong architecture). */
export function loadAddon(path: string, loader: AddonLoader = SYSTEM_LOADER): NativeAddon {
  const known = loaded.get(path);
  if (known !== undefined) return known;
  openRuntime(loader);
  const holder: { exports: unknown } = { exports: {} };
  loader.openAddon(holder, path);
  const addon = holder.exports as NativeAddon;
  if (typeof addon.createOfflineTts !== 'function' || typeof addon.createOfflineRecognizer !== 'function')
    throw new Error('the native speech engine does not have the functions this version needs');
  loaded.set(path, addon);
  return addon;
}

/** What this worker loaded natively and has not yet seen collected: weakly held, so holding it here frees nothing. */
const tracked = new Set<WeakRef<object>>();

/** Records a native handle the worker is about to drop, so {@link collectNative} knows when it is really gone. */
export function track<T extends object>(handle: T): T {
  tracked.add(new WeakRef(handle));
  return handle;
}

/**
 * Runs the collector until every native handle recorded with {@link track} has been collected, then twice more. Bun frees a
 * native handle in its finalizer, which runs on a LATER turn of the event loop than the collection that found it
 * unreachable, and a collector that scans the stack conservatively may still see the handle for a pass or two: so this takes
 * passes, with a turn between each, and waits on the handle itself rather than on memory (the allocator may keep what was
 * freed, so memory is no witness). Measured: a worker that was only terminated kept all of it, and each load and unload
 * added 0.5-0.7 GB to the daemon; a fixed number of passes freed it most times but not every time.
 */
export async function collectNative(): Promise<void> {
  let settled = 0;
  for (let pass = 0; pass < COLLECT_MAX_PASSES && settled < COLLECT_EXTRA_PASSES; pass += 1) {
    Bun.gc(true);
    await Bun.sleep(COLLECT_PAUSE_MS);
    for (const ref of tracked) if (ref.deref() === undefined) tracked.delete(ref);
    if (tracked.size === 0) settled += 1;
  }
}

const COLLECT_MAX_PASSES = 60;
const COLLECT_PAUSE_MS = 100;
/** Passes after the last handle is seen collected, for its finalizer (a turn later) to have run. */
const COLLECT_EXTRA_PASSES = 2;
