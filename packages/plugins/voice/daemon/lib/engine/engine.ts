import type { Clock } from '@ferretry/kernel/contract';
import { type Duration, seconds } from '@ferretry/std';
import {
  type SpokenLanguage,
  type TinyPack,
  type VoiceEngineApi,
  VoiceEngineError,
  type VoiceEngineFailureCode,
  type VoiceFailure,
  type VoiceEngineSelfTest,
  type VoiceEngineView,
  type VoiceMachineEngine,
  type VoiceRuntime,
  type VoiceSpan,
  type VoiceStopWords,
  type VoiceTranscription,
  type VoiceTurn,
} from '../../../contract/index.ts';
import {
  GOOGLE_CHOICES,
  GOOGLE_LIB_ROLE,
  type GoogleChoice,
  type GoogleLibrary,
  type GoogleParts,
} from '../google/catalog.ts';
import { installLibrary } from '../google/install.ts';
import { GoogleTurns, type GoogleThread, TurnUnavailable } from '../google/turns.ts';
import type { KeywordPort } from '../stream/keyword-spotter.ts';
import type { DetectorEngine } from './detector-engine.ts';
import { detailOf } from './detail.ts';
import { installCodeOf } from './install-code.ts';
import { FAST_VOICE, slowVoice } from './voice-words.ts';
import { OfflineTurn } from './offline-turn.ts';
import { NATIVE_ADDON_ROLE, type NativeParts } from '../native/catalog.ts';
import {
  asUnavailable,
  installNativeFirst,
  NativeUnavailable,
  reasonOf,
  type SpeechKind,
} from '../native/install.ts';
import {
  INSTALL_MADE_ROOM,
  MAX_CONSECUTIVE_STOPS,
  madeRoom,
  startedOr,
  StopLedger,
  wasStopped,
} from '../native/stopped.ts';
import type { TestWait } from '../room/room-keeper.ts';
import { TINY_FILES, type TinyModelFiles, tinyLabel, tinyLanguage, tinyPackOf, type TinyParts } from '../tiny/catalog.ts';
import { ENGINE_FILES, ENGINE_LABEL, type EngineFile } from './catalog.ts';
import {
  cancelledError,
  CANCELLED_SENTENCE,
  ensureRoom,
  installFiles,
  missingOf,
  removeAdded,
  throwIfCancelled,
  wholeRoles,
} from './installer.ts';
import type { EngineCompanion, EnginePathsPort, HttpPort, LetGo, SpeechThread } from './ports.ts';
import {
  LOAD_ROLES,
  type LoadRole,
  NATIVE_LOAD_ROLES,
  type NativeLoadRole,
  type PinnedFile,
  type SpeechCall,
  type TinyPackFiles,
  SPEECH_SAMPLE_RATE,
} from './protocol.ts';
import { IDLE_UNLOAD } from './stay.ts';

/** A time in seconds to the hundredth: a log line carries numbers a person can read. */
const roundSeconds = (seconds: number): number => Math.round(seconds * 100) / 100;

/** How long the native engine is given to let go of its models before its thread is ended regardless. */
const RELEASE_WAIT = seconds(8);

export interface EngineParts {
  readonly http: HttpPort;
  readonly files: EnginePathsPort;
  readonly clock: Pick<Clock, 'after'>;
  /** How long it stays in memory after a use, asked at each one (`stay.ts`). Absent: {@link IDLE_UNLOAD}. */
  readonly idle?: () => Duration;
  /** What this machine is called, read at each use (the owner can rename it while the daemon runs). */
  readonly machine: () => string;
  /** Starts one speech thread: a worker thread for WebAssembly, a child process for the native engine (so its library cannot end the daemon). */
  readonly start: (kind: SpeechKind) => SpeechThread;
  readonly log: {
    info(message: string, fields?: Readonly<Record<string, string | number | boolean | null | undefined>>): void;
    warn(message: string, fields?: Readonly<Record<string, string | number | boolean | null | undefined>>): void;
  };
  /** Room in memory for one model, asked right before it is loaded (`room-keeper.ts`): a refusal in one sentence, or what to call when the load is over. */
  readonly room?: (
    model: 'google' | 'google-small' | 'native' | 'wasm' | 'tiny',
    fastByInstall?: boolean,
    test?: TestWait,
  ) => Promise<() => void>;
  /** The WebAssembly engine's files, which are all of them on a machine with no native build. */
  readonly catalog?: readonly EngineFile[];
  /** The native engine: this machine's pinned library and its thread budget. Absent: WebAssembly only. */
  readonly native?: NativeParts;
  /** TinyASR: our own build of its library, and what it may use. Absent: this build has none. */
  readonly tiny?: TinyParts;
  /** Google's engine: this machine's pinned library. Absent: today's engine only. */
  readonly google?: GoogleParts;
  /** Starts Google's speech child (a process of its own, so a fault in its library ends it and not the daemon). */
  readonly startGoogle?: () => GoogleThread;
  /** The keyword spotter of a playing reply (`keyword-engine.ts`), when this machine has one: it never touches the speech engine's own state. */
  readonly keywords?: {
    open(): Promise<KeywordPort | undefined>;
    lacking(): Promise<VoiceStopWords | undefined>;
    fetchAgain(): void;
    leaveWithHearing(why?: LetGo): Promise<void>;
  };
  /** The native engine's voice detector on a speech thread of its own (`detector-engine.ts`): absent or failing, the engine's own thread detects as before. */
  readonly detector?: Pick<DetectorEngine, 'detect' | 'unload'>;
  /** Called after an Install that ended without a failure (best effort: it never delays or fails the Install). Used to fetch the speaker model beside the engine. */
  readonly afterInstall?: () => void;
  /**
   * A model another feature fetches beside the native engine and that lives and dies with it (the speaker model), read at each use
   * because that feature registers after this one. Its size is counted in the native Install's size, its notice goes out with the
   * view, and Remove deletes it too. Absent: nothing rides along.
   */
  readonly companion?: () => EngineCompanion | undefined;
  /**
   * Which engine the person picked, read at each use (a pick in Settings is heard from the next load). `undefined`: nothing was picked, so a
   * fresh Install takes TinyASR where this machine has it, else the native engine.
   */
  readonly choice?: () => VoiceMachineEngine | undefined;
}

/** What Google's engine needs on this machine, all at once: its library, its model and how to start its child. Absent: this machine cannot run it. */
interface GoogleKit {
  readonly library: GoogleLibrary;
  readonly model: EngineFile;
  readonly choice: GoogleChoice;
  readonly start: () => GoogleThread;
}

/** What the pick names at one moment, read together: Google's kit (none where this machine cannot run it) and whether a person picked it. */
interface GooglePick {
  readonly kit: GoogleKit | undefined;
  readonly picked: boolean;
}

/** Which engine is loaded: Google's streaming one, or one that decodes on a speech thread. */
type EngineKind = 'google' | SpeechKind;

/** TinyASR and the fast listening, as Settings says them (Google's two: `GOOGLE_CHOICES`). */
const OWN_CHOICES = {
  tiny: {
    label: 'TinyASR',
    description: 'Needs less power, makes more mistakes. Hears one language at a time.',
    measured:
      'In English about 4.9 of 100 words were wrong, against 2.6 for the fast listening. We measured English, German and Spanish; not its other languages.',
    credit: 'TinyASR by dkaraush and Telegram Messenger (Apache-2.0), built by us from its published source; Silero voice detection (MIT).',
  },
  fast: {
    label: 'Fast listening',
    description: 'The bigger model: fewer mistakes, more memory and power. Hears 25 languages by itself.',
    measured: 'In English about 2.6 of 100 words were wrong, against 4.9 for TinyASR.',
    credit: 'Parakeet TDT 0.6B v3 by NVIDIA (CC-BY-4.0), run by sherpa-onnx (Apache-2.0).',
  },
} as const;

const SUPERSEDED = 'Speech was stopped while it was loading.';
const GOOGLE_LABELS: Record<GoogleChoice, string> = {
  google: "Parakeet TDT 0.6B v3 on Google's speech engine, with Silero voice detection",
  'google-small': "Parakeet TDT-CTC 110M (small) on Google's speech engine, with Silero voice detection",
};

const SENTENCES: Record<VoiceEngineFailureCode, string> = {
  download_failed: 'The speech files could not be downloaded. Check this machine’s internet and try again.',
  hash_mismatch: 'A downloaded speech file was not the file this version expects, so nothing was kept. Try again.',
  write_failed: 'The speech files could not be saved on this machine. Check its free disk space and try again.',
  // The installer words this one itself (it knows the sizes); this is only the fallback.
  no_disk: 'This machine does not have enough free disk space for the speech files.',
  no_memory: 'This machine does not have enough free memory to load speech right now. Close something and try again.',
  load_failed:
    'The speech files are saved but the engine could not start with them. Try again, or remove it and install again.',
  cancelled: CANCELLED_SENTENCE,
};

/** TinyASR would not run here, and nothing else is installed: Install says what it can bring instead, and never fetches that by itself. */
class TinyUnavailable extends VoiceEngineError {
  constructor(sentence: string, cause: unknown) {
    super('load_failed', sentence, { cause });
    this.name = 'TinyUnavailable';
  }
}

const inMb = (bytes: number): string => `${String(Math.round(bytes / 1_000_000))} MB`;

interface Loaded {
  /** What detects voice (and, for today's engines, decodes it): a worker thread, or the native child. */
  readonly thread: SpeechThread;
  readonly kind: EngineKind;
  /** Google's child, when it is the engine: it decodes, `thread` only detects voice. */
  readonly google?: { readonly thread: GoogleThread; readonly turns: GoogleTurns };
  /** The Google model that was chosen when this was loaded: a loaded Google engine is stale once the pick moves. */
  readonly choice: GoogleChoice;
  readonly loadMs: number;
  readonly memoryMb: number;
  /** TinyASR's packs this thread holds or is loading, by id. */
  readonly packs?: Map<string, Promise<void>>;
  /** The language it was last used in: what a page that only looks must not change. */
  language?: SpokenLanguage;
  /** The pick and the language it was last found right for, so that the disk is not asked again at each sound. */
  fits?: string;
}

/** The two small files voice detection (Silero) needs: every engine, Google's included, detects the pause with it. */
const VAD_ROLES: readonly string[] = ['ort-wasm', 'vad'];

/** The roles only the WebAssembly engine reads (everything else is read by both). */
const WASM_ONLY_ROLES: readonly string[] = ['sherpa-wasm'];

/** A load that never began: no other engine is tried after it, and no engine is blamed. */
const isRefusal = (error: unknown): boolean =>
  error instanceof VoiceEngineError && (error.code === 'not_ready' || error.code === 'no_memory');

/** The one line that says why a native start failed (a refused hash or the loader's own words). */
const reasonFor = (error: unknown): string =>
  error instanceof VoiceEngineError && error.code === 'hash_mismatch'
    ? 'its saved files were not the pinned ones, so they were deleted'
    : reasonOf(error);

const STOPPED_WHILE_SAVING =
  'The speech files could not be saved, because the voice process on this machine stopped. Try again.';

/** What Settings says when an Install ends on this error: its own code, or a failed download when it is none of ours. */
function failureOf(error: unknown): VoiceFailure {
  const code = installCodeOf(error);
  // A download whose voice process stopped is not the disk's fault.
  if (code === 'write_failed' && wasStopped(error))
    return { code, sentence: madeRoom(error) ? INSTALL_MADE_ROOM : STOPPED_WHILE_SAVING };
  return {
    code,
    // Both name what is missing in numbers, and the room keeper what a person can choose instead.
    sentence:
      (code === 'no_disk' || code === 'no_memory' || error instanceof TinyUnavailable) && error instanceof Error
        ? error.message
        : SENTENCES[code],
  };
}

/** Google's own library said no: it would not open here, or it would not load the model. The only failure after which an engine that worked gives way to today's. */
class GoogleRefused extends Error {
  constructor(cause: unknown) {
    super(String((cause as Error | undefined)?.message ?? cause), { cause });
    this.name = 'GoogleRefused';
  }
}

/** How Google's worker says that the library refused (`google.worker.ts`): nothing else a call can fail with begins like this (a stop, a thread the voice host never opened, a refusal of ours). */
const LIBRARY_REFUSED = /^The speech engine could not (?:probe|load): /u;

/** The answer of Google's child to its probe or its load, with a refusal of the library itself marked as that. */
const orRefused = async <T>(answer: Promise<T>): Promise<T> =>
  await answer.catch((error: unknown) => {
    throw LIBRARY_REFUSED.test(String((error as Error | undefined)?.message)) ? new GoogleRefused(error) : error;
  });

/** Whether Google's library itself refused, however deep the refusal is wrapped. */
function wasRefused(error: unknown): boolean {
  if (error instanceof GoogleRefused) return true;
  const cause = (error as { cause?: unknown } | null)?.cause;
  return cause !== undefined && wasRefused(cause);
}

/**
 * The machine speech engine (owner decision O2, and what it was measured to need): sherpa-onnx in a worker thread,
 * NATIVE where the machine can run its compiled library (Parakeet decodes about six times faster, on several threads) and
 * WebAssembly where it cannot. It owns three things: what is installed (read from disk, so a restart forgets nothing), the
 * background install, and the one worker thread, started on first use and ended after {@link IDLE_UNLOAD} without a call
 * so its memory is freed.
 *
 * WHICH ENGINE comes first is the person's pick; with none, TinyASR where its files are here for the language that is spoken, else what this machine
 * already had ({@link SpeechEngine.order}). TINYASR HEARS ONE LANGUAGE and is told which with each use. Behind the pick it
 * is decided as the reply voice's is (`../reply/engine.ts`): the native files complete and not failed here
 * (native), else the WebAssembly files complete (WebAssembly). Install tries native first and falls to WebAssembly only
 * when the library would not START.
 */
export class SpeechEngine implements VoiceEngineApi {
  private installing: Promise<void> | undefined;
  /** Removes running now: their files are going away, so no load starts. */
  private removals = 0;
  /** The Removes running now, over when their files are gone: an Install pressed meanwhile begins after them. */
  private removing: Promise<unknown> | undefined;
  /** Stops the running Install (the person's Cancel): its downloads end, and what it added is deleted. */
  private installAbort: AbortController | undefined;
  /** While an Install's own test loads: that load may wait for the other one's to end, and the view says so. */
  private testing: TestWait | undefined;
  private waitsForTest = false;
  private doneBytes = 0;
  private failure: VoiceFailure | undefined;
  private selfTest: VoiceEngineSelfTest | undefined;
  private thread: SpeechThread | undefined;
  private loading: Promise<SpeechThread> | undefined;
  private cancelIdle: (() => void) | undefined;
  /** Bumped by every {@link unload}: a load that began before it is superseded and ends its own thread. */
  private generation = 0;
  /** Why the native library is not what runs, once this process saw it fail; forgotten at a restart. */
  private get nativeFailure(): string | undefined {
    return this.nativeReason;
  }
  /** A new reason is a start that failed until its site says otherwise (`nativeCause`, set right after); no reason has no cause. */
  private set nativeFailure(reason: string | undefined) {
    this.nativeReason = reason;
    this.nativeCause = 'start';
    this.nativeError = undefined;
  }
  private nativeReason: string | undefined;
  /** What the load behind {@link nativeFailure} threw, for a proof that met the slower engine in its place: whose fault it was is read from it. */
  private nativeError: unknown;
  private nativeCause: 'start' | 'stopped' = 'start';
  /** Why Google's engine is not what runs, once this process saw it fail (said once here and once in the log); forgotten at a restart or a new Install. */
  private get googleFailure(): string | undefined {
    return this.googleReason;
  }
  /** As {@link nativeFailure}: assigning a reason resets its cause to a start that failed; `googleCause` is set right after where it is another. */
  private set googleFailure(reason: string | undefined) {
    this.googleReason = reason;
    this.googleCause = 'start';
    this.googleError = undefined;
  }
  private googleReason: string | undefined;
  /** Why TinyASR is not what runs, once this process saw it fail; forgotten at a restart, a new pick, or an Install that tries it again. */
  private tinyFailure: string | undefined;
  /** As {@link nativeError}, for TinyASR. */
  private tinyError: unknown;
  /** The language the Install that is running now was pressed in. */
  private installLanguage: SpokenLanguage;
  /** Turns that are open on a speech thread: the engine under them is not swapped for another person's language. */
  private openTurns = 0;
  /** As {@link nativeError}, for Google's engine. */
  private googleError: unknown;
  private googleCause: 'start' | 'stopped' | 'install' = 'start';
  /** Why the last Install did not finish, when an installed engine kept carrying speech anyway: said beside that engine, never a failed state. */
  private installFailure: string | undefined;
  /** Why the fast engine would not start during the Install that is running now: only the failure detail of THAT Install reads it. */
  private nativeUnavailable: string | undefined;
  /** Which engine the last self-test proved: a measurement of another engine is never shown beside the one that runs now. */
  private selfTestKind: EngineKind | undefined;
  /** The engine that made the ledger's latest stop, so the line never blames another engine for it. */
  private stoppedBy: EngineKind | undefined;
  /** The reasons behind {@link installFailure}, for the (i). */
  private installDetail: string | undefined;
  /** Whether an engine was READY (installed, and not failed) when the running Install began: files saved by an Install that failed its proof are not one. */
  private carrying = false;
  /** What the running Install's last proof threw: a failure that already IS a proof is not proved a second time. */
  private proofError: unknown;
  /** The native host's stops since a call last succeeded: a few in a row give the engine up for the WebAssembly one. */
  private readonly stops = new StopLedger();
  /** What an install in flight is fetching, so the progress bar's total follows a fall to WebAssembly. */
  private installKind: EngineKind | undefined;
  /** The pick the Install that is running now was pressed with: its download, its size and its name stay on it, whatever the pick does meanwhile. */
  private installPick: GooglePick | undefined;
  /** An engine that is still freeing its model: the next one is loaded only after it, so two models are never held at once. */
  private retiring: Promise<void> | undefined;

  constructor(private readonly parts: EngineParts) {}

  private get catalog(): readonly EngineFile[] {
    return this.parts.catalog ?? ENGINE_FILES;
  }

  private get nativeAddonFiles(): readonly EngineFile[] {
    return this.parts.native?.target?.files ?? [];
  }

  /** The files both engines read. */
  private get shared(): readonly EngineFile[] {
    return this.catalog.filter(file => !WASM_ONLY_ROLES.includes(file.role));
  }

  private get wasmOnly(): readonly EngineFile[] {
    return this.catalog.filter(file => WASM_ONLY_ROLES.includes(file.role));
  }

  /** Google's files: its library, its model and the two small voice-detection files. Empty when this machine cannot run Google's engine at all. While an Install runs it is the set of the pick that was pressed: what is on disk, what works and what is kept are all judged by that one. */
  private get googleSet(): readonly EngineFile[] {
    const { kit } = this.installPick ?? this.googlePick;
    return kit === undefined ? [] : this.setOf(kit);
  }

  /** THE file set of one captured kit: its library, its model and the voice-detection files. Every check, the memory ask, the hash and the child's paths of one load or Install read this set and no other. */
  private setOf(kit: GoogleKit): readonly EngineFile[] {
    return [kit.library, kit.model, ...this.catalog.filter(file => VAD_ROLES.includes(file.role))];
  }

  /** The Google model in use: the small one only when the person picked it and this build has it; everything else is the larger one. */
  private get googleChoice(): GoogleChoice {
    return this.parts.google?.small !== undefined && this.parts.choice?.() === 'google-small'
      ? 'google-small'
      : 'google';
  }

  private get googleKit(): GoogleKit | undefined {
    const { google, startGoogle } = this.parts;
    if (google?.target === undefined || startGoogle === undefined) return undefined;
    const small = this.googleChoice === 'google-small' ? google.small : undefined;
    return {
      library: google.target.library,
      model: small?.model ?? google.model,
      choice: this.googleChoice,
      start: startGoogle,
    };
  }

  private get googlePick(): GooglePick {
    const pick = this.parts.choice?.();
    return { kit: this.googleKit, picked: pick === 'google' || pick === 'google-small' };
  }

  /** The pick moved since it was last seen: what was said about the other model (a failure, a stop count, its self-test) is not said about this one. */
  private seenChoice: VoiceMachineEngine | undefined;
  private noteChoice(): void {
    const pick = this.parts.choice?.();
    const now = pick === 'tiny' || pick === 'fast' ? pick : this.googleChoice;
    const moved = this.seenChoice !== undefined && this.seenChoice !== now;
    this.seenChoice = now;
    if (!moved || this.installing !== undefined) return;
    this.googleFailure = undefined;
    this.tinyFailure = undefined;
    this.failure = undefined;
    this.installFailure = undefined;
    this.installDetail = undefined;
    this.selfTest = undefined;
    this.stops.clear();
  }

  /**
   * Whether what is loaded was loaded for another pick, or cannot serve this language as the engine of this machine would, and nothing is using it (a
   * turn open keeps the engine it began on).
   */
  private async staleLoad(pin?: GoogleKit, language?: SpokenLanguage): Promise<boolean> {
    const loaded = this.loadedAt;
    if (loaded === undefined || loaded.google?.turns.busy === true) return false;
    if (
      loaded.choice !== (pin?.choice ?? this.googleChoice) &&
      (loaded.kind === 'google' || (await this.installedKind(language)) === 'google')
    )
      return true;
    if (pin !== undefined || this.parts.tiny === undefined) return false;
    const asked = `${this.parts.choice?.() ?? ''} ${language ?? ''}`;
    if (loaded.fits === asked) return false;
    const wanted = await this.installedKind(language);
    if (wanted !== undefined && wanted !== loaded.kind) return this.openTurns === 0;
    loaded.fits = asked;
    return false;
  }

  private get tinyFiles(): TinyModelFiles {
    return this.parts.tiny?.models ?? TINY_FILES;
  }

  /** TinyASR's files that Install fetches for a language: its pack, the voice finder and the pause check's two. Empty when it does not have it, or this build has no library. */
  private tinySet(language: SpokenLanguage): readonly EngineFile[] {
    const pack = tinyPackOf(language);
    if (this.parts.tiny?.library === undefined || pack === undefined) return [];
    const { packs, finder } = this.tinyFiles;
    return [
      packs[pack.id] as EngineFile,
      finder,
      ...this.catalog.filter(file => VAD_ROLES.includes(file.role)),
    ];
  }

  /** The whole of what a TinyASR Install brings: also the native library, without the big model, for the voice lock and the stop words. */
  private tinyPlan(language: SpokenLanguage): readonly EngineFile[] {
    const set = this.tinySet(language);
    return set.length === 0 ? [] : [...set, ...this.nativeAddonFiles];
  }

  /** Whether TinyASR is the engine to have here: it was picked, or nobody picked one and it is the default. */
  private get tinyFirst(): boolean {
    const pick = this.parts.choice?.();
    return pick === 'tiny' || (pick === undefined && this.parts.tiny?.byDefault === true);
  }

  /** Whether Install would bring TinyASR now: it is the one to have, it has the language, and it has not failed here. */
  private tinyWanted(language: SpokenLanguage): boolean {
    return this.tinyFirst && this.tinyFailure === undefined && this.tinySet(language).length > 0;
  }

  /**
   * THE ORDER the engines are used in: the pick first, then what else may be on disk. With no pick, the lightest that is here; but for a caller
   * that does not say what it speaks (an older page) one that hears every language comes before it.
   */
  private order(language: SpokenLanguage): readonly EngineKind[] {
    const pick = this.parts.choice?.();
    if (pick === 'fast') return ['native', 'wasm', 'tiny'];
    if (!this.tinyFirst) return ['google', 'native', 'wasm', 'tiny'];
    if (pick === undefined && language === undefined) return ['google', 'native', 'tiny', 'wasm'];
    return ['tiny', 'google', 'native', 'wasm'];
  }

  /** Whether an engine's files are here for this language and it has not failed. */
  private async usable(kind: EngineKind, language: SpokenLanguage): Promise<boolean> {
    switch (kind) {
      case 'tiny':
        return this.tinyFailure === undefined && (await this.has(this.tinySet(language)));
      case 'google':
        return this.googleFailure === undefined && (await this.googleOnDisk());
      case 'native':
        return this.nativeFailure === undefined && (await this.has(this.nativeSet));
      case 'wasm':
        return await this.has(this.catalog);
    }
  }

  /** Empty when this machine has no native build: then there is no native set to be ready. */
  private get nativeSet(): readonly EngineFile[] {
    return this.nativeAddonFiles.length === 0 ? [] : [...this.shared, ...this.nativeAddonFiles];
  }

  private async has(files: readonly EngineFile[]): Promise<boolean> {
    return files.length > 0 && (await missingOf(this.parts.files, files)).length === 0;
  }

  /**
   * Whether every one of Google's files is on disk, AT ANY SIZE. Google's set is not judged by size alone (as `has` does): a file that is
   * there at the wrong size is a Google engine that fails its check at the next load, which says why and deletes it, not an absent one
   * that quietly hands the speech to the built-in engine with nothing said.
   */
  private async googleOnDisk(set: readonly EngineFile[] = this.googleSet): Promise<boolean> {
    if (set.length === 0) return false;
    for (const file of set) if ((await this.parts.files.size(file)) === undefined) return false;
    return true;
  }

  private async installedKind(language: SpokenLanguage): Promise<EngineKind | undefined> {
    for (const kind of this.order(language)) if (await this.usable(kind, language)) return kind;
    return undefined;
  }

  /** Whether one of today's engines is installed whole: what Install may try next when Google's does not run. Never a reason to call an Install done: see {@link carries}. */
  private async fallbackInstalled(): Promise<boolean> {
    return (await this.has(this.nativeSet)) || (await this.has(this.catalog));
  }

  /**
   * THE meaning of "a working engine": one was READY (loaded and serving) when this Install began, and its files are still there. Files
   * alone are never that: an Install that saved every file and then failed its proof leaves files and no engine. Every place that
   * reports ready, or ends an Install as a success without proving an engine, asks this; files only choose what to try next.
   */
  private async carries(): Promise<boolean> {
    return this.carrying && (await this.installedKind(this.installLanguage)) !== undefined;
  }

  /** {@link carries} for today's engines: what keeps speech going, with Google's reason said, when Google's files would not install or start. */
  private async carriesFallback(): Promise<boolean> {
    return (await this.carries()) && (await this.fallbackInstalled());
  }

  /**
   * A failure with the reasons behind it, for the (i): what the engine itself said when it would not start (a library name, a path), why
   * Google's engine is not the one that runs, and why the fast native one is not. The line stays the plain sentence of its code.
   */
  private reasoned(failed: VoiceFailure, error: unknown): VoiceFailure {
    if (failed.code === 'cancelled') return failed;
    const own = error instanceof VoiceEngineError && error.cause === undefined ? undefined : reasonOf(error);
    return { ...failed, ...detailOf([own, this.tinyWhy(), this.googleWhy(), this.nativeWhy()]) };
  }

  /** Why TinyASR is not the one that runs, when it was tried and failed here. */
  private tinyWhy(): string | undefined {
    return this.tinyFailure === undefined
      ? undefined
      : `TinyASR could not start on ${this.parts.machine()} (${this.tinyFailure})`;
  }

  /** Why the fast native engine is not the one that runs, when it was tried and failed here. */
  private nativeWhy(): string | undefined {
    const why = this.nativeFailure ?? this.nativeUnavailable;
    return why === undefined ? undefined : `The fast native engine could not start on ${this.parts.machine()} (${why})`;
  }

  /** What Settings says when an engine was given up on (Google's, or the fast one that stopped) and nothing else is installed to take over. */
  private strandedFailure(): VoiceFailure {
    const machine = this.parts.machine();
    return {
      code: 'load_failed',
      // The line says what to do; Google's own words (a library name, a path) wait behind the (i) and in the log.
      // True in every state: what Try again fetches (Google's files, the fast engine or the built-in one) is the machine's to choose.
      sentence: `Speech could not start on ${machine}. Try again.`,
      ...detailOf([
        this.tinyWhy(),
        this.googleFailure === undefined
          ? undefined
          : `Google's speech engine could not start on ${machine} (${this.googleFailure})`,
        this.nativeWhy(),
      ]),
    };
  }

  /** Why the fast engine is not what runs: the cause of the failure of the engine that was given up last (the fast native one, else Google's). */
  private slowCause(): 'start' | 'stopped' | 'install' | undefined {
    if (this.nativeFailure !== undefined) return this.nativeCause;
    return this.googleFailure === undefined ? undefined : this.googleCause;
  }

  private planOf(kind: EngineKind, { kit }: GooglePick, language: SpokenLanguage): readonly EngineFile[] {
    if (kind === 'tiny') return this.tinyPlan(language);
    if (kind === 'google') return kit === undefined ? [] : this.setOf(kit);
    return kind === 'native' ? this.nativeSet : this.catalog;
  }

  /**
   * Whether Google's engine is this machine's to use at all. THE NATIVE ENGINE COMES FIRST: Google's costs more memory while it runs, so
   * it is a person's pick, never what a fresh Install ends on by itself. It stays the engine of a machine that already has its files,
   * and of one with no native build of ours.
   */
  private async googleIsOurs({ kit, picked }: GooglePick): Promise<boolean> {
    if (kit === undefined || this.parts.choice?.() === 'fast') return false;
    // Its own two files are the sign that Google is what runs here: the voice-detection files belong to every engine, and one that was
    // damaged and deleted is fetched again by Install, not a reason to change the engine.
    return picked || this.nativeAddonFiles.length === 0 || (await this.googleOnDisk([kit.library, kit.model]));
  }

  /** Whether Install would try Google's engine now: it is this machine's to use and it has not failed here. */
  private async googleWanted(pick: GooglePick): Promise<boolean> {
    return this.googleFailure === undefined && (await this.googleIsOurs(pick));
  }

  /** The sentence that says why Google's engine is not what runs (once it was tried or could not be), or nothing when it was never ruled out. */
  private googleWhy(): string | undefined {
    const google = this.parts.google;
    if (google === undefined) return undefined;
    const machine = this.parts.machine();
    if (google.target === undefined) return `There is no Google speech engine for ${google.platform}`;
    if (this.googleFailure === undefined) return undefined;
    // Files that would not download, verify or save never got as far as starting.
    return this.googleCause === 'install'
      ? `Google's speech engine could not be installed on ${machine} (${this.googleFailure})`
      : `Google's speech engine could not start on ${machine} (${this.googleFailure})`;
  }

  private async bytesPresent(files: readonly EngineFile[]): Promise<number> {
    let total = 0;
    for (const file of files) if ((await this.parts.files.size(file)) === file.bytes) total += file.bytes;
    return total;
  }

  /**
   * WHAT RUNS, as ONE quiet sentence (never green, never a library name or a path), and the raw reasons behind it as `detail` for the (i):
   * why Google's engine is not the one that runs, what stopped the one that does, and what the last Install could not do. The reasons
   * are also in the log, where they were written when they happened.
   */
  private runtimeOf(kind: EngineKind, upgradeBytes: number | undefined): VoiceRuntime {
    const machine = this.parts.machine();
    const upgrade = this.installFailure;
    const unfinished = upgrade === undefined ? '' : ` The last Install did not finish: ${upgrade}`;
    const stopped = this.stoppedBy === kind ? this.stops.latest : undefined;
    const threadsOf = (threads: number): string => `up to ${String(threads)} ${threads === 1 ? 'thread' : 'threads'}`;
    const stoppedLine = `Speech stopped on ${machine} for a moment. It starts again the next time it is needed.`;
    if (kind === 'tiny') {
      const threads = this.parts.tiny?.threads() ?? 1;
      return {
        kind,
        threads,
        sentence: stopped !== undefined ? `${stoppedLine}${unfinished}` : `${FAST_VOICE}${unfinished}`,
        ...detailOf([
          stopped === undefined ? undefined : `TinyASR stopped: ${stopped}`,
          this.installDetail,
          `TinyASR runs on ${threadsOf(threads)}.`,
        ]),
      };
    }
    if (kind === 'google') {
      // The library sizes its own thread pool and has no setting for it, so no thread count is said here.
      return {
        kind,
        sentence: stopped !== undefined ? `${stoppedLine}${unfinished}` : `${FAST_VOICE}${unfinished}`,
        ...detailOf([
          stopped === undefined ? undefined : `Google's speech engine stopped: ${stopped}`,
          this.installDetail,
        ]),
      };
    }
    const reasons = [
      this.tinyWhy(),
      this.googleWhy(),
      // The ledger is forgotten once an engine is given up, so a stop noted here is this engine's own.
      kind === 'native' && stopped !== undefined ? `The fast native engine stopped: ${stopped}` : undefined,
    ];
    if (kind === 'native') {
      const threads = this.parts.native?.threads() ?? 1;
      return {
        kind,
        threads,
        sentence: stopped !== undefined ? `${stoppedLine}${unfinished}` : `${FAST_VOICE}${unfinished}`,
        ...detailOf([
          ...reasons,
          this.installDetail,
          `The fast native engine runs on ${threadsOf(threads)}.`,
        ]),
        ...(upgradeBytes === undefined ? {} : { upgradeBytes }),
      };
    }
    const native = this.parts.native;
    const nativeReason =
      native === undefined
        ? undefined
        : native.target === undefined
          ? `There is no native engine for ${native.platform}`
          : this.nativeWhy();
    const google = this.parts.google;
    return {
      kind,
      threads: 1,
      sentence: `${slowVoice({
        gaveUp: this.slowCause(),
        installable: upgradeBytes !== undefined,
        nothingHere:
          (native === undefined || native.target === undefined) &&
          (google === undefined || google.target === undefined),
      })}${unfinished}`,
      ...detailOf([...reasons, nativeReason, this.installDetail]),
      ...(upgradeBytes === undefined ? {} : { upgradeBytes }),
    };
  }

  async view(asked?: SpokenLanguage): Promise<VoiceEngineView> {
    this.noteChoice();
    // An Install that runs is about the language it was pressed in, whoever looks.
    const language = this.installing === undefined ? asked : this.installLanguage;
    // An idle engine loaded for the other pick is let go now (the next use would): what is said below is about what serves next.
    if (this.installing === undefined && (await this.staleLoad(undefined, this.loadedAt?.language)))
      await this.unload('pick');
    const installed = await this.installedKind(language);
    const kind = this.installing === undefined ? installed : undefined;
    // An Install is shown as what it was pressed for; its engine is `next` until it has decided (see `runInstall`).
    const pick = this.installPick ?? this.googlePick;
    const googleWanted = await this.googleWanted(pick);
    const tinyWanted = this.tinyWanted(language);
    const next = tinyWanted ? 'tiny' : googleWanted ? 'google' : this.nativeSet.length === 0 ? 'wasm' : 'native';
    const fetching = this.installing === undefined ? undefined : (this.installKind ?? next);
    const plan = this.planOf(fetching ?? installed ?? next, pick, language);
    // The companion rides with the native library: its download is part of what Install costs.
    const companion = this.bringsLibrary(plan) ? this.parts.companion?.() : undefined;
    const sizeBytes = plan.reduce((sum, file) => sum + file.bytes, 0) + (companion?.model.bytes ?? 0);
    const present = (await this.bytesPresent(plan)) + (companion === undefined ? 0 : await companion.bytesOnDisk());
    // Saved is not ready: a failure after the download (the models would not load) keeps it `failed` until a retry.
    // Google's engine was given up on and nothing else is installed: failed, with the reason, not a bare "not installed".
    // The same when the fast engine stopped (or would not start) and the built-in one is not there either: not "Not installed".
    const stranded =
      this.installing === undefined &&
      this.failure === undefined &&
      installed === undefined &&
      ((this.tinyFailure !== undefined && (await this.has(this.tinySet(language)))) ||
        (this.googleFailure !== undefined && (await this.googleOnDisk())) ||
        (this.nativeFailure !== undefined && (await this.has(this.nativeSet))));
    const failure = this.failure ?? (stranded ? this.strandedFailure() : undefined);
    const state =
      this.installing !== undefined
        ? 'installing'
        : failure !== undefined
          ? 'failed'
          : kind !== undefined
            ? 'ready'
            : 'not_installed';
    // A machine on today's engine is offered the better one: Google's when it can run here, else the native sherpa one.
    const better =
      kind === undefined || kind === 'google' || kind === 'tiny'
        ? []
        : tinyWanted
          ? // Picked, or from the slow engine, it is what Install would switch to; beside a fast one it is only offered (`lighter`).
            kind === 'wasm' || this.parts.choice?.() === 'tiny'
            ? this.tinyPlan(language)
            : []
          : googleWanted
            ? this.planOf('google', pick, language)
            : kind === 'wasm' && this.nativeFailure === undefined
              ? this.nativeSet
              : [];
    const upgradable = (await this.missingBytes(better)) || undefined;
    const lighter =
      state !== 'ready' || kind === 'tiny' || this.parts.tiny?.library === undefined || !this.tinyFirst
        ? undefined
        : this.tinySet(language).length === 0
          ? ({ noLanguage: true } as const)
          : tinyWanted && this.parts.choice?.() === undefined
            ? { sizeBytes: await this.missingBytes(this.tinyPlan(language)) }
            : undefined;
    // Said beside a working engine only; a folder that cannot be read says nothing about it (the view itself never fails for it).
    const stopWords = state === 'ready' ? await this.parts.keywords?.lacking().catch(() => undefined) : undefined;
    return {
      state,
      machine: this.parts.machine(),
      label:
        (kind ?? fetching ?? next) === 'tiny'
          ? tinyLabel(tinyPackOf(language) as TinyPack)
          : this.googleFailure === undefined && (kind ?? fetching ?? next) === 'google'
            ? GOOGLE_LABELS[pick.kit?.choice ?? 'google']
            : ENGINE_LABEL,
      sizeBytes,
      doneBytes: state === 'installing' ? Math.max(this.doneBytes, present) : present,
      loaded: this.thread !== undefined && this.loading === undefined,
      ...(state === 'installing' && this.waitsForTest ? { waiting: true } : {}),
      ...(failure !== undefined && state === 'failed' ? { failure } : {}),
      ...(this.selfTest !== undefined && state === 'ready' && this.selfTestKind === kind
        ? { selfTest: this.selfTest }
        : {}),
      ...(kind !== undefined && state === 'ready' ? { runtime: this.runtimeOf(kind, upgradable) } : {}),
      ...(this.parts.tiny?.library !== undefined
        ? this.everyChoice(kind ?? installed ?? next, language)
        : (await this.googleIsOurs(this.googlePick))
          ? this.choiceView()
          : {}),
      ...(lighter === undefined ? {} : { lighter }),
      ...(stopWords === undefined ? {} : { stopWords }),
      ...(companion === undefined
        ? {}
        : { speaker: { label: companion.model.label, sizeBytes: companion.model.bytes, notice: companion.notice } }),
    };
  }

  /** Whether a plan brings the native library (the fast engine's and TinyASR's do): the voice lock's model then comes with it. */
  private bringsLibrary(files: readonly EngineFile[]): boolean {
    const library = this.nativeAddonFiles;
    return library.length > 0 && library.every(file => files.includes(file));
  }

  /** What a plan would really download on this machine, the voice lock's model with it. */
  private async missingBytes(plan: readonly EngineFile[]): Promise<number> {
    const companion = this.bringsLibrary(plan) ? this.parts.companion?.() : undefined;
    return (
      (await missingOf(this.parts.files, plan)).reduce((sum, file) => sum + file.bytes, 0) +
      (companion === undefined ? 0 : companion.model.bytes - (await companion.bytesOnDisk()))
    );
  }

  /** Every engine this machine can run, each with its whole download; nothing to choose where there is only one. */
  private everyChoice(runs: EngineKind, language: SpokenLanguage): Pick<VoiceEngineView, 'choice'> {
    const sized = (plan: readonly EngineFile[]): number => {
      const companion = this.bringsLibrary(plan) ? this.parts.companion?.() : undefined;
      return plan.reduce((sum, file) => sum + file.bytes, 0) + (companion?.model.bytes ?? 0);
    };
    const tiny = this.tinyPlan(language);
    const options = [
      ...(tiny.length === 0 ? [] : [{ id: 'tiny' as const, ...OWN_CHOICES.tiny, sizeBytes: sized(tiny) }]),
      {
        id: 'fast' as const,
        ...OWN_CHOICES.fast,
        sizeBytes: sized(this.nativeSet.length === 0 ? this.catalog : this.nativeSet),
      },
      ...(this.choiceView().choice?.options ?? []),
    ];
    if (options.length < 2) return {};
    const running = runs === 'tiny' ? 'tiny' : runs === 'google' ? this.googleChoice : 'fast';
    const pick = this.parts.choice?.();
    // A pick that is not offered here (TinyASR in a language it does not have) is not shown as chosen: what runs is.
    const selected = options.some(option => option.id === pick) ? (pick as VoiceMachineEngine) : running;
    return { choice: { selected, options } };
  }

  /** The Google models a person can pick between, when this machine can run Google's engine and this build has the small one. */
  private choiceView(): Pick<VoiceEngineView, 'choice'> {
    const { google } = this.parts;
    if (this.googleKit === undefined || google?.small === undefined) return {};
    const models: Record<GoogleChoice, EngineFile> = { google: google.model, 'google-small': google.small.model };
    return {
      choice: {
        selected: this.googleChoice,
        options: (Object.keys(models) as GoogleChoice[]).map(id => ({
          id,
          ...GOOGLE_CHOICES[id],
          sizeBytes: models[id].bytes,
        })),
      },
    };
  }

  async install(language?: SpokenLanguage): Promise<VoiceEngineView> {
    this.noteChoice();
    if (this.installing === undefined) {
      this.installLanguage = language ?? 'en';
      // Whether the engine was READY (installed and not in a failed state) as this Install began. Saved files are not that: a first
      // Install that saved everything and then failed its proof leaves files on disk and a failed state, and a retry must not read them
      // as a working engine.
      const wasReady = this.failure === undefined;
      this.failure = undefined;
      this.installFailure = undefined;
      this.installDetail = undefined;
      this.proofError = undefined;
      this.doneBytes = 0;
      // Which engine it fetches is decided by `runInstall`: that reads the disk, and nothing may be awaited before this Install can be
      // cancelled and keeps Remove out.
      this.installKind = undefined;
      const pick = this.googlePick;
      this.installPick = pick;
      const abort = new AbortController();
      this.installAbort = abort;
      const before: { whole?: ReadonlySet<string> } = {};
      const run = this.runInstall(wasReady, abort.signal, before, pick)
        .catch(async (error: unknown) => {
          const failed = this.reasoned(failureOf(error), error);
          if (failed.code === 'cancelled') {
            await this.settleCancelled(before.whole);
            return;
          }
          this.parts.log.warn('voice.engine.install_failed', { code: failed.code });
          // ONE RULE for every step of an Install (Google's fetch, verify or probe; the native disk check, download, verify or probe; the
          // memory check): an engine that was ready and still loads keeps carrying speech, so it stays READY and the reason is said beside
          // it. With none, the files saved so far are only what to try: the engine they make is PROVED, and it is ready only if it loads
          // (the reason said beside it); otherwise the Install ends failed, with the real code of the step that failed.
          if (await this.carries()) {
            this.installFailure = failed.sentence;
            this.installDetail = failed.detail;
          } else await this.settleUnproven(failed, error);
        })
        .then(() => {
          // Never after an Install the person cancelled (a working engine stays ready then, with no failure set) or one that failed a step.
          if (abort.signal.aborted || this.failure !== undefined || this.installFailure !== undefined) return;
          try {
            this.parts.afterInstall?.();
          } catch {
            // A side fetch that cannot start is never the Install's failure.
          }
        })
        .finally(() => {
          this.nativeUnavailable = undefined;
          this.installing = undefined;
          this.installKind = undefined;
          this.installPick = undefined;
          this.installAbort = undefined;
        });
      // Whoever waits for it hears how it went; when nobody does (a disk that cannot be read in the middle), it is no error of the daemon's.
      run.catch(() => undefined);
      this.installing = run;
    }
    return await this.view(language);
  }

  /**
   * The person's Cancel: stops the download where it is, WAITS until the Install has really ended (the file being written is
   * dropped, not left half saved), and answers the machine's state then. With no Install running it changes nothing.
   */
  async cancelInstall(language?: SpokenLanguage): Promise<VoiceEngineView> {
    this.installAbort?.abort();
    await this.installing;
    return await this.view(language);
  }

  /** Every file an Install of this machine may save: what Remove deletes. */
  private get everyFile(): readonly EngineFile[] {
    const { google, tiny } = this.parts;
    const models =
      google === undefined ? [] : [google.model, ...(google.small === undefined ? [] : [google.small.model])];
    const light = tiny?.library === undefined ? [] : [tiny.library, ...Object.values(this.tinyFiles.packs), this.tinyFiles.finder];
    return [...new Set([...this.catalog, ...this.nativeAddonFiles, ...this.googleSet, ...models, ...light])];
  }

  /**
   * Ends an Install the person cancelled. The files it saved are deleted (only those: what was whole before it began, a working
   * engine's files, stays exactly as it was). A working engine stays READY and says so beside it; with none, the Install ends
   * as the one sentence that says it was cancelled, which Try again clears.
   */
  private async settleCancelled(before: ReadonlySet<string> | undefined): Promise<void> {
    this.parts.log.info('voice.engine.install_cancelled', {});
    await this.unloadIfFree();
    await this.landed();
    // What was there before is not known when that look itself was cut short: then nothing was fetched yet, and nothing is deleted.
    if (before !== undefined) await removeAdded(this.parts.files, this.everyFile, before);
    if (await this.carries()) this.installFailure = 'You cancelled it. The speech engine you already had was kept.';
    else this.failure = { code: 'cancelled', sentence: CANCELLED_SENTENCE };
  }

  /**
   * Ends an Install that failed a step with no engine ready before it. The files saved so far only say what to try: that engine is
   * PROVED, and it is ready (the failed step's reason said beside it) only if it loads; if it does not, the Install ends failed with the
   * proof's real code. A failure that already was a proof, or nothing saved to prove, ends failed with the failed step's own.
   */
  private async settleUnproven(failed: VoiceFailure, error: unknown): Promise<void> {
    const kind = error === this.proofError ? undefined : await this.installedKind(this.installLanguage);
    if (kind === undefined) {
      this.failure = failed;
      return;
    }
    try {
      await this.proveItLoads(kind, kind === 'google' ? this.installPick?.kit : undefined);
      this.installFailure = failed.sentence;
      this.installDetail = failed.detail;
    } catch (proof) {
      // The proof's own code (no_memory, load_failed...) says why voice cannot run; anything else keeps the step that failed.
      this.failure = proof instanceof VoiceEngineError ? this.reasoned(failureOf(proof), proof) : failed;
    }
  }

  private async runInstall(
    wasReady: boolean,
    signal: AbortSignal,
    before: { whole?: ReadonlySet<string> },
    pick: GooglePick,
  ): Promise<void> {
    if (this.removing !== undefined) await this.removing;
    throwIfCancelled(signal);
    const whole = await wholeRoles(this.parts.files, this.everyFile);
    before.whole = whole;
    const worked = wasReady ? await this.installedKind(this.installLanguage) : undefined;
    this.carrying = worked !== undefined;
    throwIfCancelled(signal);
    const { files, http } = this.parts;
    const count = (received: number): void => {
      this.doneBytes += received;
    };
    const fetchSet = async (set: readonly EngineFile[]): Promise<void> =>
      await installFiles(http, files, count, set, signal);
    // TinyASR is tried again as Google's engine is (below): with another engine to carry speech, or with its files gone. With neither, this Install
    // brings the engine its failure offered.
    if (
      this.tinyFailure !== undefined &&
      ((await this.installedKind(this.installLanguage)) !== undefined ||
        !(await this.has(this.tinySet(this.installLanguage))))
    )
      this.tinyFailure = undefined;
    if (this.tinyWanted(this.installLanguage)) {
      this.installKind = 'tiny';
      await this.installTiny(whole, fetchSet, signal);
      return;
    }
    // Google's engine is tried again by an Install when another engine is installed to carry speech if it fails again, or when its
    // files are gone (they are fetched anew). With neither, its saved files are the ones that just stopped it: Install fetches today's
    // engine instead (Google's stays given up, and the sentence keeps saying why) rather than loop on them.
    // The one exception is the advertised native upgrade: WebAssembly carries speech, Google already failed on this machine, and
    // Settings offers "Switch to the fast engine" (the native addon). That Install selects native and leaves Google's failure said.
    const nativeOffered =
      this.googleFailure !== undefined &&
      this.nativeFailure === undefined &&
      this.nativeSet.length > 0 &&
      (await this.installedKind(this.installLanguage)) === 'wasm';
    if (
      !nativeOffered &&
      this.googleFailure !== undefined &&
      ((await this.fallbackInstalled()) || !(await this.googleOnDisk()))
    )
      this.googleFailure = undefined;
    // Decided ONCE, from the pick this Install was pressed with: the page's size and name, the download, the proof and the cleanup all stay on it.
    const google = await this.googleWanted(pick);
    throwIfCancelled(signal);
    if (google && pick.kit !== undefined) {
      this.installKind = 'google';
      const had = { worked: worked === 'google', whole };
      if (await this.installGoogle(pick.kit, had, count, fetchSet, signal)) return;
    }
    this.installKind = this.nativeSet.length === 0 ? 'wasm' : 'native';
    this.doneBytes = 0;
    throwIfCancelled(signal);
    if (this.nativeSet.length === 0) {
      await fetchSet(this.catalog);
      throwIfCancelled(signal);
      await this.proveItLoads('wasm');
      throwIfCancelled(signal);
      return;
    }
    // A voice that is loaded (the normal case: the WebAssembly one) is ended first, so the proof below loads the NATIVE engine
    // rather than finding the running WebAssembly thread and mistaking that for a native engine that would not start.
    await this.unloadIfFree();
    // The room for the whole native plan is asked for before anything is downloaded, not file by file as it goes.
    await ensureRoom(files, await missingOf(files, this.nativeSet));
    this.nativeFailure = undefined;
    this.stops.clear();
    const result = await installNativeFirst({
      worked: worked === 'native',
      fetchAddon: async () => {
        await fetchSet(this.nativeAddonFiles);
      },
      probe: async () => {
        throwIfCancelled(signal);
        await this.probeNative();
      },
      fetchRest: async kind => {
        throwIfCancelled(signal);
        this.installKind = kind;
        if (kind === 'native') await fetchSet(this.nativeSet);
        else {
          // The bar restarts on the smaller plan; the files the native one fetched do not count toward it.
          this.doneBytes = 0;
          await fetchSet(this.catalog);
        }
      },
      prove: async kind => {
        throwIfCancelled(signal);
        await this.proveItLoads(kind);
        throwIfCancelled(signal);
      },
      retrying: reason => this.parts.log.warn('voice.engine.native_retry', { reason }),
      unavailable: reason => {
        // Kept NOW, before the built-in engine is fetched: a download that then fails must still carry why the fast engine is not running. It is not
        // the engine's failure yet: a Cancel after this leaves the fast engine exactly as it was.
        this.nativeUnavailable = reason;
        this.parts.log.warn('voice.engine.native_unavailable', { reason });
      },
      dropNative: async () => {
        await this.unloadIfFree();
        await this.landed();
        // The files may be a working engine's from before: a cancelled Install never deletes them.
        throwIfCancelled(signal);
        for (const file of this.nativeAddonFiles) if (!whole.has(file.role)) await files.remove(file);
      },
      dropWasm: async () => {
        for (const file of this.wasmOnly) await files.remove(file);
      },
    }).catch((error: unknown) => {
      // An engine that worked stays given up only when it was at fault itself; a Cancel, or anything else, leaves it to be tried at its next use.
      if (worked === 'native') this.nativeFailure = signal.aborted ? undefined : this.nativeUnavailable;
      // Given up for its own fault, it no longer carries speech: the engine beside it is ready only once it has loaded.
      if (worked === 'native' && this.nativeFailure !== undefined) this.carrying = false;
      throw error;
    });
    if (result.kept !== undefined) {
      this.nativeFailure = undefined; // what the failed proof noted against it is taken back: it is judged again at its next use
      throwIfCancelled(signal);
      // The Install's own handler says it beside the engine, which stays ready.
      throw new VoiceEngineError('load_failed', SENTENCES.load_failed, { cause: new Error(result.kept) });
    }
    if (result.reason !== undefined) this.nativeFailure = result.reason;
  }

  /**
   * Installs Google's engine: its library first and alone (the smallest part), loaded in a throwaway child BEFORE the model is
   * downloaded, so a machine that cannot run it learns that in seconds and fetches today's engine instead of both. Then the model,
   * and the engine proves itself by decoding once. Answers whether the install is SETTLED (nothing more to fetch): Google's engine
   * now runs, or an engine that already carries speech was kept because Google's failed (its reason said in Settings and the log:
   * nothing else is fetched then, so a follow-on download or disk failure can never gate out the engine that works; that holds when
   * Google's library would not even load as much as when a file would not verify). A machine that
   * could not start it with nothing installed keeps the reason and answers false, so the install goes on with today's engine.
   * A voice process that STOPS on the way is a machine that cannot run it, unless Google's engine was the one that WORKED as this Install
   * began (`had.worked`): then only its own library refusing ({@link GoogleRefused}) makes it give way to today's engine, until the next start, as
   * a refusal at any other load does; a stop, a busy line, a fault of the voice detection beside it or of the decode does not.
   * AN INSTALL DELETES ONLY WHAT IT FETCHED ITSELF, as after a Cancel: a file that was whole before it (`had.whole`) stays whatever fails,
   * so a Google engine that lacked one small file, or the library the other Google model works with, is never lost to a repair.
   * Anything else that fails (a download, a hash, the disk) with nothing installed is the person's to see and is thrown.
   */
  private async installGoogle(
    kit: GoogleKit,
    had: { readonly worked: boolean; readonly whole: ReadonlySet<string> },
    count: (received: number) => void,
    fetchSet: (set: readonly EngineFile[]) => Promise<void>,
    signal: AbortSignal,
  ): Promise<boolean> {
    const { files, http } = this.parts;
    const { library } = kit;
    const set = this.setOf(kit);
    // An engine a turn holds is left running: the proof below waits for the turn to end before it swaps.
    await this.unloadIfFree();
    this.stops.clear();
    let libraryProved = false;
    try {
      await ensureRoom(files, await missingOf(files, set));
      await installLibrary(http, files, count, library, signal);
      throwIfCancelled(signal);
      await this.probeGoogle(kit);
      libraryProved = true;
      await fetchSet(set.filter(file => file.role !== GOOGLE_LIB_ROLE));
      throwIfCancelled(signal);
      await this.proveItLoads('google', kit);
      // The proof ends by freeing the engine, which takes a moment: a Cancel pressed meanwhile is still a Cancel.
      throwIfCancelled(signal);
      return true;
    } catch (thrown) {
      // Asked first: a cancelled Install never deletes an engine, whatever failed in the same moment.
      throwIfCancelled(signal);
      if (had.worked && !wasRefused(thrown) && (thrown instanceof NativeUnavailable || wasStopped(thrown))) {
        // What the failed proof noted against it is taken back: it is judged again at its next use.
        this.googleFailure = undefined;
        this.failure = undefined;
        throw thrown instanceof NativeUnavailable
          ? new VoiceEngineError('load_failed', SENTENCES.load_failed, { cause: thrown })
          : thrown;
      }
      // The voice host holds every engine: one that brings it down as it is first installed is given up, its library included, whichever
      // step met the dead host. An engine that was ready before is not blamed: another engine may have ended the host.
      const stopped = !this.carrying && !(thrown instanceof NativeUnavailable) && wasStopped(thrown);
      const error = stopped ? new NativeUnavailable(reasonOf(thrown), { cause: thrown }) : thrown;
      // The person's Cancel is not Google failing: it ends the whole Install.
      if (error instanceof VoiceEngineError && error.code === 'cancelled') throw error;
      if (!(error instanceof NativeUnavailable)) {
        // An engine was ready and carries speech: a Google file that would not download, verify or save is Google's failure, said as
        // that, and that engine stays ready. Otherwise it is the person's to see (the Install's own handler proves what is saved).
        if (!(await this.carriesFallback())) throw error;
        this.googleFailure = reasonOf(error);
        this.googleCause = 'install';
        this.parts.log.warn('voice.engine.google_unavailable', { reason: this.googleFailure });
        return true;
      }
      this.googleFailure = error.reason;
      // A start that failed while proving the engine said it in `failure` (nothing was installed to fall back to): Install is falling back now.
      this.failure = undefined;
      this.parts.log.warn('voice.engine.google_unavailable', { reason: error.reason });
      await this.unloadIfFree();
      await this.landed();
      if (signal.aborted) this.googleFailure = undefined; // its files stay, so it goes on being the engine
      throwIfCancelled(signal);
      // A model that would not load is deleted; the library that PROVED it loads is shared with the other model, which still works with it.
      const spoiled = set.filter(file => !had.whole.has(file.role) && !VAD_ROLES.includes(file.role));
      for (const file of spoiled) if (file !== library || !libraryProved || stopped) await files.remove(file);
      // An engine that was ready stays the installed one: nothing else is fetched (a native plan's disk check could gate it out).
      // Saved files that were never proven are not one: the Install goes on to prove them.
      return await this.carriesFallback();
    }
  }

  /** TinyASR's library out of this program into the engine's folder, unless exactly it is there: an update of Ferretry brings another one. */
  private async tinyLibrary(): Promise<string> {
    const { tiny, files } = this.parts;
    if (tiny?.library === undefined) throw new Error('this machine has no TinyASR');
    if ((await files.verify([tiny.library])).length > 0) await files.put(tiny.library, tiny.read());
    return files.pathOf(tiny.library);
  }

  /**
   * Installs TinyASR: its library is tried alone before the model is downloaded. ONE THAT WILL NOT RUN HERE NEVER BRINGS THE BIG MODEL BY ITSELF: an
   * engine that was ready goes on, with the reason beside it; with none, the failure offers the other one with its size, and the next Install
   * brings that.
   */
  private async installTiny(
    whole: ReadonlySet<string>,
    fetchSet: (set: readonly EngineFile[]) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    const { files } = this.parts;
    const plan = this.tinyPlan(this.installLanguage);
    await this.unloadIfFree();
    this.stops.clear();
    try {
      await ensureRoom(files, await missingOf(files, plan));
      await this.probeTiny();
      throwIfCancelled(signal);
      await fetchSet(plan);
      throwIfCancelled(signal);
      await this.proveItLoads('tiny');
      throwIfCancelled(signal);
    } catch (error) {
      throwIfCancelled(signal);
      if (!(error instanceof NativeUnavailable)) throw error;
      this.tinyFailure = error.reason;
      this.failure = undefined;
      this.parts.log.warn('voice.engine.tiny_unavailable', { reason: error.reason });
      await this.unloadIfFree();
      await this.landed();
      for (const file of this.tinySet(this.installLanguage))
        if (!whole.has(file.role) && !VAD_ROLES.includes(file.role)) await files.remove(file);
      if (await this.carries()) throw new VoiceEngineError('load_failed', SENTENCES.load_failed, { cause: error });
      const other = this.nativeSet.length === 0 ? this.catalog : this.nativeSet;
      throw new TinyUnavailable(
        `TinyASR could not start on ${this.parts.machine()}. Install again to get the bigger model instead (${inMb(await this.missingBytes(other))}).`,
        error,
      );
    }
  }

  /** Loads TinyASR's library alone in a thread of its own: whether this machine can run it, before a model is fetched. */
  private async probeTiny(): Promise<void> {
    const library = await this.tinyLibrary();
    const thread = this.parts.start('tiny');
    try {
      await thread.call({ kind: 'probe-tiny', library });
      this.parts.log.info('voice.engine.tiny_probe', {});
    } catch (error) {
      asUnavailable(error);
    } finally {
      await thread.terminate();
    }
  }

  /** Loads Google's library alone in a child of its own, after its bytes were hashed: whether this machine can run it at all. */
  private async probeGoogle({ library, start }: GoogleKit): Promise<void> {
    const bad = await this.parts.files.verify([library]);
    if (bad.length > 0) {
      for (const file of bad) await this.parts.files.remove(file);
      throw new VoiceEngineError('hash_mismatch', SENTENCES.hash_mismatch);
    }
    const thread = start();
    try {
      await orRefused(thread.call({ kind: 'probe', lib: this.parts.files.pathOf(library) }));
      this.parts.log.info('voice.engine.google_probe', {});
    } catch (error) {
      asUnavailable(error);
    } finally {
      await thread.terminate();
    }
  }

  /** Resolves when the running install has ended (a test and the route's own follow-up wait on it). */
  async settled(): Promise<void> {
    await this.installing;
  }

  /** Loads the native library alone in a worker of its own: whether this machine can run it, before the models are fetched. */
  private async probeNative(): Promise<void> {
    const bad = await this.parts.files.verify(this.nativeAddonFiles);
    if (bad.length > 0) {
      for (const file of bad) await this.parts.files.remove(file);
      throw new VoiceEngineError('hash_mismatch', SENTENCES.hash_mismatch);
    }
    const thread = this.parts.start('native');
    try {
      const addon = this.nativeAddonFiles.find(file => file.role === NATIVE_ADDON_ROLE);
      if (addon === undefined) throw new Error('this machine has no native engine');
      const reply = await thread.call({ kind: 'probe', addon: this.parts.files.pathOf(addon) });
      if (reply.kind !== 'probe') throw new Error('unexpected reply');
      this.parts.log.info('voice.engine.native_probe', { version: reply.version });
    } catch (error) {
      asUnavailable(error);
    } finally {
      await thread.terminate();
    }
  }

  /**
   * Install ends by loading once and decoding a second of silence: "Ready" means it ran, not only that it is saved.
   * The models are then UNLOADED again, pass or fail: the proof is not a use, so nothing stays resident (about 1.8 GB
   * on WebAssembly) for ten idle minutes. The first real call loads them again. A NATIVE proof that could not load or
   * decode says so as {@link NativeUnavailable}, which sends the install to WebAssembly.
   */
  private async proveItLoads(kind: EngineKind, pin?: GoogleKit): Promise<void> {
    /** What the engine on trial itself threw, when the one beside it was tried in its place. */
    const own = (): unknown =>
      kind === 'google'
        ? this.googleError
        : kind === 'tiny'
          ? this.tinyError
          : kind === 'native'
            ? this.nativeError
            : undefined;
    try {
      // A native proof starts from nothing loaded: models woken meanwhile (they would be WebAssembly) are not the engine on trial.
      // A turn that is open is never cut off for it: the swap waits for the turn to end.
      if (kind !== 'wasm') await this.unloadWhenFree();
      this.testing = {
        signal: this.installAbort?.signal,
        waits: now => {
          this.waitsForTest = now;
        },
      };
      const loadedAt = await this.ensureLoaded(pin, false, this.installLanguage).catch((error: unknown) => {
        // The engine beside it was tried inside that load and failed as well: this proof still answers for the one on trial.
        throw own() ?? error;
      });
      if (kind !== 'wasm' && loadedAt.kind !== kind)
        throw new NativeUnavailable(
          (kind === 'google' ? this.googleFailure : kind === 'tiny' ? this.tinyFailure : this.nativeFailure) ??
            `the ${kind} engine did not start`,
          { cause: own() },
        );
      const decodeMs = (
        await this.transcribeOn(loadedAt, new Float32Array(SPEECH_SAMPLE_RATE), this.installLanguage)
      ).decodeMs;
      this.selfTest = { loadMs: loadedAt.loadMs, decodeMs, memoryMb: loadedAt.memoryMb };
      this.selfTestKind = loadedAt.kind;
      this.parts.log.info('voice.engine.ready', { ...this.selfTest, engine: loadedAt.kind });
    } catch (error) {
      let thrown = this.installAbort?.signal.aborted === true ? cancelledError() : error;
      if (kind !== 'wasm')
        try {
          asUnavailable(thrown);
        } catch (converted) {
          thrown = converted;
        }
      this.proofError = thrown;
      throw thrown;
    } finally {
      this.testing = undefined;
      await this.unloadIfFree('tested');
    }
  }

  async remove(language?: SpokenLanguage): Promise<VoiceEngineView> {
    if (this.installing !== undefined) throw new VoiceEngineError('not_ready', 'Wait for the install to finish first.');
    this.removals += 1;
    const gone = (async (): Promise<void> => {
      try {
        await this.unload('removed');
        await this.landed();
        for (const file of this.everyFile) await this.parts.files.remove(file);
        await this.parts.companion?.()?.remove();
      } finally {
        this.removals -= 1;
      }
    })();
    const over: Promise<unknown> = Promise.allSettled([this.removing, gone]).then(() => {
      if (this.removing === over) this.removing = undefined;
    });
    this.removing = over;
    await gone;
    this.selfTest = undefined;
    this.failure = undefined;
    this.installFailure = undefined;
    this.installDetail = undefined;
    this.nativeFailure = undefined;
    this.googleFailure = undefined;
    this.tinyFailure = undefined;
    this.stops.clear();
    return await this.view(language);
  }

  async fetchStopWords(language?: SpokenLanguage): Promise<VoiceEngineView> {
    this.parts.keywords?.fetchAgain();
    return await this.view(language);
  }

  /** A port for one stream's keyword spotting, or `undefined` when there is none (no model, no native library, a host that will not start). */
  async spotter(): Promise<KeywordPort | undefined> {
    return await this.parts.keywords?.open();
  }

  async transcribe(samples: Float32Array, language?: SpokenLanguage): Promise<VoiceTranscription> {
    const loaded = await this.ensureLoaded(undefined, false, language);
    const heard = await this.transcribeOn(loaded, samples, language);
    this.noteHeard(loaded.kind, heard, samples.length);
    return heard;
  }

  /** One hearing in the log: which engine ran and how many seconds, numbers only (what was said never reaches a log). */
  private noteHeard(engine: EngineKind, heard: VoiceTranscription, samples: number): void {
    this.parts.log.info('voice.engine.heard', {
      engine,
      seconds: roundSeconds(heard.decodeMs / 1000),
      audioSeconds: roundSeconds(samples / SPEECH_SAMPLE_RATE),
    });
  }

  /** A turn that says, once it is finished, which engine heard it and for how long (the interim decodes are not hearings of their own). */
  private counted(turn: VoiceTurn, engine: () => EngineKind): VoiceTurn {
    let pushed = 0;
    let ended = false;
    return {
      get decoded() {
        return turn.decoded;
      },
      push: async samples => {
        pushed += samples.length;
        return await turn.push(samples);
      },
      finish: async () => {
        const heard = await turn.finish();
        // Once, and never for a turn that was given up while it was decoding.
        if (!ended) this.noteHeard(engine(), heard, pushed);
        ended = true;
        return heard;
      },
      cancel: () => {
        ended = true;
        turn.cancel();
      },
    };
  }

  private async transcribeOn(
    loaded: Loaded,
    samples: Float32Array,
    language: SpokenLanguage,
  ): Promise<VoiceTranscription> {
    const { thread, google } = loaded;
    if (google !== undefined) {
      // Google's engine hears a take as a turn of one push.
      const turn = await this.guard(google.turns, await google.turns.open());
      try {
        await turn.push(samples);
        return await turn.finish();
      } finally {
        turn.cancel();
      }
    }
    const audioSeconds = samples.length / SPEECH_SAMPLE_RATE;
    try {
      const spoken = loaded.kind === 'tiny' ? await this.packFor(loaded, language) : {};
      const copy = samples.slice();
      const reply = await thread.call({ kind: 'transcribe', samples: copy, ...spoken }, [copy.buffer]);
      if (reply.kind !== 'transcribe') throw new VoiceEngineError('load_failed', SENTENCES.load_failed);
      this.stops.clear();
      return {
        text: reply.text,
        decodeMs: reply.decodeMs,
        realTimeFactor: audioSeconds === 0 ? 0 : reply.decodeMs / 1000 / audioSeconds,
        ...(reply.words === undefined ? {} : { words: reply.words }),
      };
    } finally {
      this.touch();
    }
  }

  /** What TinyASR is told to hear, once the thread holds that language's pack: a second person's language is loaded beside the first's. */
  private async packFor(
    loaded: Loaded,
    language: SpokenLanguage,
  ): Promise<Pick<Extract<SpeechCall, { kind: 'transcribe' }>, 'language'>> {
    const spoken = tinyLanguage(language);
    const pack = tinyPackOf(language);
    // Only while somebody else's turn holds TinyASR: this person's own engine is loaded once that turn is over.
    if (spoken === undefined || pack === undefined || loaded.packs === undefined)
      throw new TurnUnavailable('Another voice chat is still being turned into words.');
    let coming = loaded.packs.get(pack.id);
    if (coming === undefined) {
      coming = this.tinyPack(pack).then(async files => void (await loaded.thread.call({ kind: 'pack', pack: files })));
      loaded.packs.set(pack.id, coming);
      coming.catch(() => loaded.packs?.delete(pack.id));
    }
    await coming;
    return { language: spoken };
  }

  /** One pack as the worker is told it, its files looked at first: one that is not the pinned one is deleted, so that Install fetches it again. */
  private async tinyPack(pack: TinyPack): Promise<TinyPackFiles> {
    const { files } = this.parts;
    const { packs, finder } = this.tinyFiles;
    const model = packs[pack.id] as EngineFile;
    const bad = await files.verify([model, finder]);
    if (bad.length > 0) {
      for (const file of bad) await files.remove(file);
      throw new VoiceEngineError('hash_mismatch', SENTENCES.hash_mismatch);
    }
    const pinned = (file: EngineFile): PinnedFile => ({
      path: files.pathOf(file),
      bytes: file.bytes,
      sha256: file.sha256,
    });
    return { languages: pack.languages, model: pinned(model), finder: pinned(finder) };
  }

  /**
   * A turn heard as it is spoken. On Google's engine it is a stream (one at a time: the next waits for this one to finish or be
   * given up). On today's engines it is the take so far, decoded when it ends. Either way `cancel` frees the engine at once.
   */
  async openTurn(language?: SpokenLanguage): Promise<VoiceTurn> {
    const { thread, google, kind } = await this.ensureLoaded(undefined, false, language);
    if (google !== undefined)
      return this.counted(await this.guard(google.turns, await google.turns.open()), () => 'google');
    // The engine of the FINAL decode is the one the log names: the turn's last decode loads again if the engine was swapped meanwhile.
    let ranOn: EngineKind = kind;
    this.openTurns += 1;
    let open = true;
    const over = (): void => {
      if (open) this.openTurns -= 1;
      open = false;
    };
    return this.counted(
      new OfflineTurn({
        over,
        // Native decodes fast enough to show words the whole turn; WebAssembly only for a short one.
        runtime: kind === 'wasm' ? 'wasm' : 'native',
        transcribe: async samples => {
          const loaded = await this.ensureLoaded(undefined, false, language);
          ranOn = loaded.kind;
          return await this.transcribeOn(loaded, samples, language);
        },
        // A decode that does not come back cannot be interrupted: its thread is ended, and the next use starts a new one.
        abandon: () => {
          if (this.thread === thread) this.unload('stuck').catch(() => undefined);
        },
      }),
      () => ranOn,
    );
  }

  /** A Google turn that notes the engine answered (so stops are "in a row") and keeps it from unloading while it is open. */
  private async guard(_turns: GoogleTurns, turn: VoiceTurn): Promise<VoiceTurn> {
    this.touch();
    return {
      push: async samples => {
        this.touch();
        return await turn.push(samples);
      },
      finish: async () => {
        try {
          const heard = await turn.finish();
          this.stops.clear();
          return heard;
        } finally {
          this.touch();
        }
      },
      cancel: () => turn.cancel(),
    };
  }

  async detectSpeech(samples: Float32Array, language?: SpokenLanguage): Promise<readonly VoiceSpan[]> {
    return await this.detectOn(await this.ensureLoaded(undefined, false, language), samples);
  }

  /** A tenth of a second of silence is looked at, so the pause detector is loaded too. */
  async warm(language?: SpokenLanguage): Promise<void> {
    await this.detectOn(
      await this.ensureLoaded(undefined, true, language), new Float32Array(SPEECH_SAMPLE_RATE / 10),
    );
  }

  private async detectOn({ thread, kind }: Loaded, samples: Float32Array): Promise<readonly VoiceSpan[]> {
    try {
      // On the native engine and TinyASR a decode holds `thread`, and a pause check behind it waits: the detector has a thread of its own.
      const own =
        kind === 'native' || kind === 'tiny'
          ? await this.parts.detector?.detect(samples, () => this.pinnedOf(NATIVE_LOAD_ROLES))
          : undefined;
      if (own !== undefined) return own;
      const copy = samples.slice();
      const reply = await thread.call({ kind: 'detect', samples: copy }, [copy.buffer]);
      if (reply.kind !== 'detect') throw new VoiceEngineError('load_failed', SENTENCES.load_failed);
      return reply.spans;
    } finally {
      this.touch();
    }
  }

  /**
   * Ends the worker now, freeing its memory. A later call loads again. A load still in flight is SUPERSEDED: it ends
   * its own thread when it lands and never publishes it, so no worker is left behind and no second load is started here.
   */
  async unload(why?: LetGo): Promise<void> {
    await this.letGo(true, why);
  }

  /** {@link unload}; `ask` is false for a Google child stuck in a call: it could not answer, so its thread is ended at once. */
  private async letGo(ask: boolean, why?: LetGo): Promise<void> {
    this.generation += 1;
    const before = this.retiring;
    const landing = this.loading;
    this.cancelIdle?.();
    this.cancelIdle = undefined;
    const thread = this.thread;
    const google = this.loadedAt?.google?.thread;
    const native = this.loadedAt?.kind === 'native' || this.loadedAt?.kind === 'tiny';
    this.thread = undefined;
    this.loadedAt = undefined;
    this.loading = undefined;
    // The two beside it go with it, and the next load waits for them as well: the host, and what the models left in it, goes only with the last one.
    const beside = [this.parts.detector?.unload(why), this.parts.keywords?.leaveWithHearing(why)];
    const ending = (async (): Promise<void> => {
      // A native engine is asked to free its models first: a thread that is only ended keeps them (see `collectNative`).
      if (thread !== undefined && native) await this.release(thread);
      await Promise.all([
        thread?.terminate(why),
        google === undefined ? undefined : this.endGoogle(google, ask, why),
        ...beside,
      ]);
    })();
    // A child stuck in a call is not waited for: the next turn never pays for a call that will not come back (see `GoogleTurns`).
    if (ask && (google !== undefined || native)) this.retire(ending);
    // A load that is still under way cannot be ended here: it frees and ends itself when it lands, and the next one waits for that too.
    if (landing !== undefined) this.retire(this.atMost(landing));
    await Promise.all([ending, ask ? before : undefined]);
  }

  /** Holds the next load (and Remove) back until `ending` is through: a free or a landing, {@link RELEASE_WAIT} at most, and the end of its thread. */
  private retire(ending: Promise<void>): void {
    const all: Promise<void> = Promise.allSettled([this.retiring, ending]).then(() => {
      if (this.retiring === all) this.retiring = undefined;
    });
    this.retiring = all;
  }

  /** A load that was cut off ends itself once it lands ({@link RELEASE_WAIT} at most): its files are not deleted from under it. */
  private async landed(): Promise<void> {
    await this.retiring;
  }

  /** Ends Google's child, asked first to free its transcriber: a thread that is only ended leaves the model (about 1.3 GB) in the host. */
  private async endGoogle(google: GoogleThread, ask = true, why?: LetGo): Promise<void> {
    if (ask) await this.release(google);
    await google.terminate(why);
  }

  /** {@link unload}, except while a turn holds the engine: that engine is left to the turn (and to the idle timer after it). */
  private async unloadIfFree(why: LetGo = 'install'): Promise<void> {
    if (this.loadedAt?.google?.turns.busy !== true) await this.unload(why);
  }

  /** {@link unload} once no turn holds the engine: waits for the open turn to release the line, so its final decode is never cut off. */
  private async unloadWhenFree(): Promise<void> {
    for (let host = this.loadedAt?.google; host?.turns.busy === true; host = this.loadedAt?.google)
      await host.turns.idle();
    await this.unload('install');
  }

  /** Asks the thread to let go of the native handles, and waits for that (or the clock) before the thread is ended. */
  private async release(thread: { call(request: { readonly kind: 'release' }): Promise<unknown> }): Promise<void> {
    await this.atMost(thread.call({ kind: 'release' }));
  }

  /** Waits for `work`, however it ends, {@link RELEASE_WAIT} at most. */
  private async atMost(work: Promise<unknown>): Promise<void> {
    let cancel: (() => void) | undefined;
    const late = new Promise<void>(resolve => {
      cancel = this.parts.clock.after(RELEASE_WAIT, resolve);
    });
    await Promise.race([
      work.then(
        () => undefined,
        () => undefined,
      ),
      late,
    ]);
    cancel?.();
  }

  /** A native host ended on its own: said in Settings, and after too many in a row the slower engine takes over. */
  private noteStopped(reason: string, kind: 'google' | 'native' | 'tiny'): void {
    this.parts.log.warn('voice.engine.native_stopped', { reason, engine: kind });
    // Which engine the ledger's latest stop belongs to: the COUNT is shared and untouched (it is what gives an engine up), the line is not.
    this.stoppedBy = kind;
    if (this.stops.note(reason)) {
      const why = `it stopped ${MAX_CONSECUTIVE_STOPS} times in a row; the last time ${reason}`;
      if (kind === 'google') {
        this.googleFailure = why;
        this.googleCause = 'stopped';
      } else if (kind === 'tiny') this.tinyFailure = why;
      else {
        this.nativeFailure = why;
        this.nativeCause = 'stopped';
      }
      this.parts.log.warn('voice.engine.native_given_up', { reason: why, engine: kind });
    }
  }

  /** Nothing used it just now: it leaves after `after` from here (`stay.ts`). */
  rest(after: Duration): void {
    if (this.loadedAt !== undefined && this.loading === undefined) this.touch(after);
  }

  private touch(after: Duration = this.parts.idle?.() ?? IDLE_UNLOAD): void {
    this.cancelIdle?.();
    this.cancelIdle = this.parts.clock.after(after, () => {
      this.cancelIdle = undefined;
      this.parts.log.info('voice.engine.idle_unload');
      this.unload('idle').catch(() => undefined);
    });
  }

  private loadedAt: Loaded | undefined;

  private async ensureLoaded(pin?: GoogleKit, early = false, language?: SpokenLanguage): Promise<Loaded> {
    // Everything that must be waited for comes first (an engine still ending, one loaded for another pick), so that nothing is awaited
    // between the question below and the load it lets in, and two models are never held at once.
    for (;;) {
      this.noteChoice();
      if (this.retiring !== undefined) await this.retiring;
      else if (await this.staleLoad(pin, language)) await this.unload('pick');
      else if (this.retiring === undefined) break;
    }
    // Asked after the last wait, right before a load begins: an Install or a Remove may have started since the caller looked.
    if (this.removals > 0 || (early && this.installing !== undefined))
      throw new VoiceEngineError('not_ready', 'Speech is being installed or removed on this machine.');
    if (this.thread !== undefined && this.loadedAt?.thread === this.thread) {
      this.touch();
      this.loadedAt.language = language;
      return this.loadedAt;
    }
    if (this.loading === undefined) {
      const run: Promise<SpeechThread> = this.load(pin, language).finally(() => {
        // Only the load that is still current clears it: a superseded one finishing must not hide a newer one.
        if (this.loading === run) this.loading = undefined;
      });
      this.loading = run;
    }
    await this.loading;
    this.touch();
    if (this.loadedAt === undefined) throw new VoiceEngineError('load_failed', SENTENCES.load_failed);
    return this.loadedAt;
  }

  private async load(pin: GoogleKit | undefined, language: SpokenLanguage): Promise<SpeechThread> {
    const generation = this.generation;
    if (pin === undefined && this.parts.tiny !== undefined && (await this.installedKind(language)) === 'tiny') {
      try {
        return await this.loadWith('tiny', generation, language);
      } catch (error) {
        if (generation !== this.generation) throw new VoiceEngineError('not_ready', SUPERSEDED);
        if (isRefusal(error)) throw error;
        // A host that STOPPED is given another start at the next use, until it has stopped too often in a row.
        if (wasStopped(error) && this.tinyFailure === undefined) throw error;
        this.tinyFailure ??= reasonFor(error);
        this.tinyError = error;
        this.parts.log.warn('voice.engine.tiny_failed', { reason: this.tinyFailure });
        // What was here before TinyASR carries on; with nothing else here, say why, once.
        if ((await this.installedKind(language)) === undefined) {
          this.failure = this.strandedFailure();
          throw error;
        }
      }
    }
    // The kit is captured BEFORE anything is awaited, and its one file set is what is checked, counted, hashed and handed to the child:
    // a pick that moves while the disk is read changes the next load, never this one.
    const live = pin ?? this.googleKit;
    const set = live === undefined ? [] : this.setOf(live);
    const kit =
      this.googleFailure === undefined && live !== undefined && (await this.googleOnDisk(set)) ? live : undefined;
    if (kit !== undefined) {
      try {
        return await this.loadGoogle(generation, kit);
      } catch (error) {
        // A load that was given up says nothing about the engine that has taken its place: only the current one is blamed.
        if (generation !== this.generation) throw new VoiceEngineError('not_ready', SUPERSEDED);
        // Google's engine failed to start here: today's engine, when its files are there, carries on.
        if (isRefusal(error)) throw error;
        // A host that STOPPED (a crash, a deadline) is given another start at the next use, until it has stopped too often in a row.
        if (wasStopped(error) && this.googleFailure === undefined) throw error;
        this.googleFailure ??= reasonFor(error);
        this.googleError = error;
        this.parts.log.warn('voice.engine.google_failed', { reason: this.googleFailure });
        if (!(await this.has(this.nativeSet)) && !(await this.has(this.catalog))) {
          // Nothing to fall back to is installed: say why, once, and that Install fetches today's engine (Google's is not tried again until then).
          this.failure = this.strandedFailure();
          throw error;
        }
      }
    }
    if (this.nativeFailure === undefined && (await this.has(this.nativeSet))) {
      try {
        return await this.loadWith('native', generation, language);
      } catch (error) {
        // A load that was given up says nothing about the engine that has taken its place: only the current one is blamed.
        if (generation !== this.generation) throw new VoiceEngineError('not_ready', SUPERSEDED);
        // The native library failed to start here: the WebAssembly files, when they are there, carry on.
        if (isRefusal(error)) throw error;
        // A host that STOPPED (a crash, a deadline) is given another start at the next use, until it has stopped too often in a row.
        if (wasStopped(error) && this.nativeFailure === undefined) throw error;
        this.nativeFailure ??= reasonFor(error);
        this.nativeError = error;
        this.parts.log.warn('voice.engine.native_failed', { reason: this.nativeFailure });
        if (!(await this.has(this.catalog)) && !(await this.usable('tiny', language))) throw error;
      }
    }
    // The pick was another engine and that one is not here (any more): the light one is better than none.
    const builtIn = await this.has(this.catalog);
    if (!builtIn && this.parts.tiny !== undefined && (await this.usable('tiny', language)))
      return await this.loadWith('tiny', generation, language);
    if (!builtIn)
      throw new VoiceEngineError('not_ready', 'Speech is not installed on this machine yet.');
    return await this.loadWith('wasm', generation, language);
  }

  /**
   * The files a load hands the worker, by role: each one's path and pin. The worker reads and hashes the bytes it loads itself
   * (`speech.worker.ts`), so a model never passes through the daemon.
   */
  private pinnedOf<R extends string>(roles: readonly R[]): Record<R, PinnedFile> {
    const out = {} as Record<R, PinnedFile>;
    for (const role of roles) {
      const file = this.catalog.find(candidate => candidate.role === role);
      if (file === undefined) throw new VoiceEngineError('not_ready', 'Speech is not installed on this machine yet.');
      out[role] = { path: this.parts.files.pathOf(file), bytes: file.bytes, sha256: file.sha256 };
    }
    return out;
  }

  /**
   * Loads Google's engine: its CHILD (library and model, prewarmed) and, beside it, the worker that detects the pause (Silero, from
   * the two small files). Every load re-hashes the library AND the model first, and loads them from those paths and no others.
   */
  private async loadGoogle(generation: number, kit: GoogleKit): Promise<SpeechThread> {
    const { library, model, start, choice } = kit;
    const files = this.parts.files;
    const bad = await files.verify(this.setOf(kit));
    if (bad.length > 0) {
      for (const file of bad) await files.remove(file);
      throw new VoiceEngineError('hash_mismatch', SENTENCES.hash_mismatch);
    }
    const small = this.pinnedOf<NativeLoadRole>(NATIVE_LOAD_ROLES);
    // Remove and then Install ends on the fast engine only where there is one of ours and nobody picked Google (`googleIsOurs`).
    const fastByInstall = this.nativeAddonFiles.length > 0 && this.parts.choice?.() === undefined;
    const loaded = await this.parts.room?.(choice, fastByInstall, this.testing);
    if (generation !== this.generation) {
      loaded?.();
      throw new VoiceEngineError('not_ready', SUPERSEDED);
    }
    const voice = startedOr(loaded, () => this.parts.start('wasm'));
    let google: GoogleThread | undefined;
    const end = async (): Promise<void> =>
      void (await Promise.all([voice.terminate(), google === undefined ? undefined : this.endGoogle(google)]));
    try {
      // Starting the child is inside the same cleanup as loading it: a spawn that throws must not leave the voice-detection worker behind.
      const child = start();
      google = child;
      child.onEnd(stopped => {
        if (this.loadedAt?.google?.thread === child) {
          this.thread = undefined;
          this.loadedAt = undefined;
          this.loading = undefined;
          voice.terminate().catch(() => undefined);
        }
        if (stopped !== undefined) this.noteStopped(stopped, 'google');
      });
      const [detect, decode] = await Promise.all([
        voice.call({ kind: 'load', engine: 'vad', files: small }),
        orRefused(
          child.call({
            kind: 'load',
            lib: files.pathOf(library),
            model: files.pathOf(model),
          }),
        ),
      ]);
      if (detect.kind !== 'load' || decode.kind !== 'load') throw new Error('unexpected reply');
      if (generation !== this.generation) {
        await end();
        throw new VoiceEngineError('not_ready', SUPERSEDED);
      }
      this.thread = voice;
      this.loadedAt = {
        thread: voice,
        kind: 'google',
        choice,
        loadMs: Math.max(detect.loadMs, decode.loadMs),
        memoryMb: decode.memoryMb,
        google: {
          thread: child,
          turns: new GoogleTurns(child, this.parts.clock, () => {
            if (this.loadedAt?.google?.thread === child) this.letGo(false, 'stuck').catch(() => undefined);
          }),
        },
      };
      this.parts.log.info('voice.engine.loaded', {
        loadMs: Math.round(this.loadedAt.loadMs),
        memoryMb: decode.memoryMb,
        engine: 'google',
      });
      return voice;
    } catch (error) {
      if (error instanceof VoiceEngineError && error.code === 'not_ready') throw error;
      await end();
      this.parts.log.warn('voice.engine.load_error', {
        reason: String((error as Error)?.message ?? error).slice(0, 400),
        engine: 'google',
      });
      throw new VoiceEngineError('load_failed', SENTENCES.load_failed, { cause: error });
    } finally {
      loaded?.();
    }
  }

  private async loadWith(kind: SpeechKind, generation: number, language: SpokenLanguage): Promise<SpeechThread> {
    const files = this.parts.files;
    let call: Parameters<SpeechThread['call']>;
    let packs: Map<string, Promise<void>> | undefined;
    if (kind === 'tiny') {
      const pack = tinyPackOf(language) as TinyPack;
      call = [
        {
          kind: 'load',
          engine: 'tiny',
          library: await this.tinyLibrary(),
          threads: this.parts.tiny?.threads() ?? 1,
          pack: await this.tinyPack(pack),
          files: this.pinnedOf<NativeLoadRole>(NATIVE_LOAD_ROLES),
        },
      ];
      packs = new Map([[pack.id, Promise.resolve()]]);
    } else if (kind === 'native') {
      // A native load proves the addon, both shared libraries AND the models against their pins before it loads them, each file
      // by its remembered proof (`file-proofs.ts`) when the file is exactly the one proved (same identity, ctime and pin, inside
      // the week), and by hashing it otherwise: the files sit in a folder other programs of this user can write.
      const bad = await files.verify(this.nativeSet);
      if (bad.length > 0) {
        // Not the pinned bytes: not loaded, and deleted, so the next Install fetches them again.
        for (const file of bad) await files.remove(file);
        throw new VoiceEngineError('hash_mismatch', SENTENCES.hash_mismatch);
      }
      const addon = this.nativeAddonFiles.find(file => file.role === NATIVE_ADDON_ROLE);
      if (addon === undefined) throw new VoiceEngineError('not_ready', 'Speech is not installed on this machine yet.');
      const path = (role: string): string => files.pathOf({ role });
      const small = this.pinnedOf<NativeLoadRole>(NATIVE_LOAD_ROLES);
      call = [
        {
          kind: 'load',
          engine: 'native',
          addon: files.pathOf(addon),
          threads: this.parts.native?.threads() ?? 1,
          paths: { encoder: path('encoder'), decoder: path('decoder'), joiner: path('joiner'), tokens: path('tokens') },
          files: small,
        },
      ];
    } else {
      // The WebAssembly engine reads every file itself, so every one is checked first (and a bad one is deleted, as for native).
      const bad = await files.verify(this.catalog);
      if (bad.length > 0) {
        for (const file of bad) await files.remove(file);
        throw new VoiceEngineError('hash_mismatch', SENTENCES.hash_mismatch);
      }
      call = [{ kind: 'load', engine: 'wasm', files: this.pinnedOf<LoadRole>(LOAD_ROLES) }];
    }
    const loaded = await this.parts.room?.(kind, false, this.testing);
    if (generation !== this.generation) {
      loaded?.();
      throw new VoiceEngineError('not_ready', SUPERSEDED);
    }
    const thread = startedOr(loaded, () => this.parts.start(kind));
    thread.onEnd(stopped => {
      if (this.thread === thread) {
        this.thread = undefined;
        this.loadedAt = undefined;
        this.loading = undefined;
      }
      if (stopped !== undefined && kind !== 'wasm') this.noteStopped(stopped, kind);
    });
    try {
      const reply = await thread.call(...call);
      if (reply.kind !== 'load') throw new Error('unexpected reply');
      if (generation !== this.generation) {
        // Unloaded or removed while this was loading: this thread was never published, so it ends here, a native one after freeing its models.
        if (kind !== 'wasm') await this.release(thread);
        await thread.terminate();
        throw new VoiceEngineError('not_ready', SUPERSEDED);
      }
      this.thread = thread;
      this.loadedAt = {
        thread,
        kind,
        choice: this.googleChoice,
        loadMs: reply.loadMs,
        memoryMb: reply.memoryMb,
        ...(packs === undefined ? {} : { packs }),
      };
      this.parts.log.info('voice.engine.loaded', {
        loadMs: Math.round(reply.loadMs),
        memoryMb: reply.memoryMb,
        engine: kind,
      });
      return thread;
    } catch (error) {
      if (error instanceof VoiceEngineError && error.code === 'not_ready') throw error;
      await thread.terminate();
      this.parts.log.warn('voice.engine.load_error', {
        reason: String((error as Error)?.message ?? error).slice(0, 400),
        engine: kind,
      });
      throw new VoiceEngineError('load_failed', SENTENCES.load_failed, { cause: error });
    } finally {
      loaded?.();
    }
  }
}
