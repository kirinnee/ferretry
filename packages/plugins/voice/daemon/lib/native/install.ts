import { VoiceEngineError } from '../../../contract/index.ts';
import { wasStopped } from './stopped.ts';

/** Which engine an install ended on. */
export type RuntimeKind = 'native' | 'wasm';
/** Every engine that decodes on a speech thread: those two, and TinyASR. */
export type SpeechKind = RuntimeKind | 'tiny';

/**
 * The native engine would not start on this machine: its message is what a person is told (a missing library, a wrong
 * architecture). It is the ONE failure that sends an install to the WebAssembly engine; a download that failed, a file that
 * was not the pinned one or a disk that is full is the person's to see, never quietly turned into the slower engine.
 */
export class NativeUnavailable extends Error {
  constructor(
    readonly reason: string,
    options?: ErrorOptions,
  ) {
    super(reason, options);
    this.name = 'NativeUnavailable';
  }
}

/** The one line a person is shown for why the native engine did not start: the loader's own words, trimmed. */
export function reasonOf(error: unknown): string {
  const cause = (error as { cause?: unknown } | null)?.cause;
  const message = String((cause as Error | undefined)?.message ?? (error as Error | undefined)?.message ?? error);
  return message
    .replace(/^The (?:reply voice|speech engine) could not (?:load|probe): /u, '')
    .replace(/\s+/gu, ' ')
    .replace(/\.$/u, '')
    .trim()
    .slice(0, 160);
}

/** Turns what a native start threw into {@link NativeUnavailable}, except the refusals that are not about the library. */
export function asUnavailable(error: unknown): never {
  if (error instanceof NativeUnavailable) throw error;
  if (
    error instanceof VoiceEngineError &&
    (error.code === 'no_memory' || error.code === 'not_ready' || error.code === 'cancelled')
  )
    throw error;
  throw new NativeUnavailable(reasonOf(error), { cause: error });
}

/** How the voice's workers say that the library itself refused (`speech.worker.ts`, `reply.worker.ts`): nothing else a call fails with begins like this. */
const LIBRARY_REFUSED = /^The (?:reply voice|speech engine) could not (?:probe|load): /u;

/** Whether a failed test tells something about the engine itself: its library refused, or one of its files was not the pinned one (and is deleted). */
function itsOwnFault(error: unknown): boolean {
  if (error instanceof VoiceEngineError && error.code === 'hash_mismatch') return true;
  if (LIBRARY_REFUSED.test(String((error as Error | undefined)?.message))) return true;
  const cause = (error as { cause?: unknown } | null)?.cause;
  return cause !== undefined && itsOwnFault(cause);
}

export interface NativeInstallSteps {
  /** The native engine WORKED as this Install began (ready, its files whole). It then gives way only by its own fault: see {@link NativeInstallResult.kept}. */
  readonly worked?: boolean;
  /** The native files of this machine's package, downloaded and hash-checked (the library alone, the smallest part). */
  readonly fetchAddon: () => Promise<void>;
  /** Loads the addon alone in a worker. Throws {@link NativeUnavailable} when this machine cannot run it. */
  readonly probe: () => Promise<void>;
  /** The files the engine needs besides the library, for this kind of engine. */
  readonly fetchRest: (kind: RuntimeKind) => Promise<void>;
  /** Proves the engine works by using it once; the install ends only when it did. Throws {@link NativeUnavailable} for native. */
  readonly prove: (kind: RuntimeKind) => Promise<void>;
  /** The voice process stopped under the probe or the proof, and the step is tried once more: said in the log. */
  readonly retrying: (reason: string) => void;
  /**
   * The native engine did not start, said BEFORE anything is fetched in its place: a download of the built-in engine that then fails must
   * still carry why the fast one is not running.
   */
  readonly unavailable?: (reason: string) => void;
  /** The native engine did not start: the files this Install fetched for it are deleted, so a restart does not try them again. What was whole before stays. */
  readonly dropNative: () => Promise<void>;
  /** The native engine runs: the WebAssembly engine's own files are dead weight and are deleted. */
  readonly dropWasm: () => Promise<void>;
}

export interface NativeInstallResult {
  readonly kind: RuntimeKind;
  /** Why the native engine is not the one running, when it was tried and did not start. */
  readonly reason?: string;
  /** Why this Install did not finish, when the engine that worked before it was kept as it was: nothing was fetched in its place, nothing deleted. */
  readonly kept?: string;
}

/**
 * Install, native first. The library is fetched alone first and loaded before the big model is downloaded, so a machine
 * that cannot run it learns that in seconds and downloads the WebAssembly engine's files instead of both. Then the model
 * is fetched and the engine proves itself by speaking or decoding once. A native engine that fails EITHER test ends on the
 * WebAssembly engine, with the reason kept to be said; anything else that fails is thrown to the caller untouched.
 *
 * A PROCESS THAT STOPPED IS NOT A LIBRARY THAT WILL NOT LOAD. Both engines share one voice process: a crash in the other one, the
 * system's out-of-memory kill or a missed deadline ends it under this test too. So ONE stop in the whole install gets one more try, on
 * a new process; a second stop goes on as any other failure. A refusal with its own code (no memory, a cancel) is never tried again,
 * and each try begins by looking for the person's Cancel (the steps do).
 *
 * AN ENGINE THAT WORKED IS NOT TRADED FOR A STOPPED PROCESS. When the native engine worked as the Install began (`worked`), only its own
 * fault sends it to the WebAssembly engine; after two stops, or a decode that failed, it goes on being the engine (`kept`).
 */
export async function installNativeFirst(steps: NativeInstallSteps): Promise<NativeInstallResult> {
  let retried = false;
  const survivingOneStop = async (step: () => Promise<void>): Promise<void> => {
    try {
      await step();
    } catch (error) {
      if (retried || error instanceof VoiceEngineError || !wasStopped(error)) throw error;
      retried = true;
      steps.retrying(error instanceof NativeUnavailable ? error.reason : reasonOf(error));
      await step();
    }
  };
  await steps.fetchAddon();
  try {
    await survivingOneStop(steps.probe);
    await steps.fetchRest('native');
    await survivingOneStop(async () => await steps.prove('native'));
  } catch (error) {
    if (!(error instanceof NativeUnavailable)) throw error;
    if (steps.worked === true && !itsOwnFault(error)) return { kind: 'native', kept: error.reason };
    steps.unavailable?.(error.reason);
    await steps.dropNative();
    await steps.fetchRest('wasm');
    await steps.prove('wasm');
    return { kind: 'wasm', reason: error.reason };
  }
  await steps.dropWasm();
  return { kind: 'native' };
}
