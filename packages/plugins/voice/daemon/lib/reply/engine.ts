import type { Clock } from '@ferretry/kernel/contract';
import { type Duration, seconds } from '@ferretry/std';
import {
  REPLY_SPEAKER_ID,
  type ReplySpeech,
  type ReplyVoiceApi,
  type ReplyVoiceSelfTest,
  type ReplyVoiceView,
  type VoiceEngineFailureCode,
  type VoiceFailure,
  VoiceEngineError,
  type VoiceRuntime,
} from '../../../contract/index.ts';
import type { EngineFile } from '../engine/catalog.ts';
import {
  cancelledError,
  CANCELLED_SENTENCE,
  ensureRoom,
  installFiles,
  missingOf,
  removeAdded,
  throwIfCancelled,
  wholeRoles,
} from '../engine/installer.ts';
import { detailOf } from '../engine/detail.ts';
import { installCodeOf } from '../engine/install-code.ts';
import { IDLE_UNLOAD } from '../engine/stay.ts';
import { FAST_VOICE, slowVoice } from '../engine/voice-words.ts';
import type { EnginePathsPort, HttpPort, LetGo, ReplyThread } from '../engine/ports.ts';
import { NATIVE_ADDON_ROLE, type NativeParts } from '../native/catalog.ts';
import { asUnavailable, installNativeFirst, NativeUnavailable, reasonOf, type RuntimeKind } from '../native/install.ts';
import {
  INSTALL_MADE_ROOM,
  MAX_CONSECUTIVE_STOPS,
  madeRoom,
  startedOr,
  StopLedger,
  wasStopped,
} from '../native/stopped.ts';
import type { TestWait } from '../room/room-keeper.ts';
import { KeepUp } from './keep-up.ts';
import type { ReplyPace } from './pace.ts';
import { REPLY_FILES, REPLY_LABEL, REPLY_NATIVE_MODEL, REPLY_SHARED_ROLES, type ReplyFile } from './catalog.ts';

/** How long the native engine is given to let go of its models before its thread is ended regardless. */
const RELEASE_WAIT = seconds(8);

/** The line the install proves the voice with. It is spoken to nobody and measured, never stored. */
const TEST_LINE = 'Let me check the failing test.';

export interface ReplyEngineParts {
  readonly http: HttpPort;
  readonly files: EnginePathsPort;
  readonly clock: Pick<Clock, 'after'>;
  /** Room in memory for the voice, asked right before it is loaded (`room-keeper.ts`): a refusal in one sentence, or what to call when the load is over. */
  readonly room?: (model: 'reply-native' | 'reply-wasm', test?: TestWait) => Promise<() => void>;
  /** How long it stays in memory after a use, asked at each one (`stay.ts`). Absent: {@link IDLE_UNLOAD}. */
  readonly idle?: () => Duration;
  /** What this machine is called, read at each use (the owner can rename it while the daemon runs). */
  readonly machine: () => string;
  /** How fast the voice speaks (`replyVoice.speed` of `voice.yaml`), read at each line so a change is heard from the next sentence. Absent: 1.0. */
  readonly speed?: () => number;
  /** Starts one reply thread. */
  readonly start: (kind: RuntimeKind) => ReplyThread;
  readonly log: {
    info(message: string, fields?: Readonly<Record<string, string | number | boolean | null | undefined>>): void;
    warn(message: string, fields?: Readonly<Record<string, string | number | boolean | null | undefined>>): void;
  };
  /** The WebAssembly engine's files (the whole install when there is no native engine). */
  readonly catalog?: readonly ReplyFile[];
  /** The fp32 model the native engine reads. */
  readonly nativeModel?: ReplyFile;
  /** The native engine: this machine's pinned library and its thread budget. Absent: WebAssembly only. */
  readonly native?: NativeParts;
  /** Whether this machine is too slow to speak, measured and remembered. Absent: never. */
  readonly pace?: ReplyPace;
}

const SUPERSEDED = 'The reply voice was stopped while it was loading.';
const TOO_SLOW = 'This machine makes the reply voice slower than it is heard.';
/** Why words were left out of a line: Kokoro has sounds for English letters and digits, and none for any other script or symbol. */
const UNSPOKEN_WORDS = 'some words had no letter or digit the reply voice can say, so they were left out';
/** A line of nothing the voice can say is not handed to it: the native engine crashes on a line with no word in it. */
const UNSPOKEN_LINE = 'the line had no letter or digit the reply voice can say, so it was skipped';

/** A download whose voice process stopped is not the disk's fault. */
const STOPPED_WHILE_SAVING =
  'The reply voice could not be saved, because the voice process on this machine stopped. Try again.';

const SENTENCES: Record<VoiceEngineFailureCode, string> = {
  download_failed: 'The reply voice could not be downloaded. Check this machine’s internet and try again.',
  hash_mismatch: 'A downloaded voice file was not the file this version expects, so nothing was kept. Try again.',
  write_failed: 'The reply voice could not be saved on this machine. Check its free disk space and try again.',
  no_disk: 'This machine does not have enough free disk space for the reply voice.',
  no_memory:
    'This machine does not have enough free memory to load the reply voice right now. Close something and try again.',
  cancelled: CANCELLED_SENTENCE,
  load_failed:
    'The reply voice is saved but could not start with these files. Try again, or remove it and install again.',
};

interface Loaded {
  readonly thread: ReplyThread;
  readonly kind: RuntimeKind;
  readonly loadMs: number;
  readonly memoryMb: number;
}

/**
 * The reply voice (owner decision O2, and what it was measured to need): Kokoro through sherpa-onnx in a worker thread of
 * its own, NATIVE where the machine can run sherpa-onnx's compiled library and WebAssembly where it cannot. It owns what is
 * installed (read from disk, so a restart forgets nothing), the background install, and the thread, started on first use
 * and ended after {@link IDLE_UNLOAD} without a call so its memory is freed.
 *
 * WHICH ENGINE is decided by the files on disk and one thing it learned this run: the native files are complete and have
 * not failed here (native), else the WebAssembly files are complete (WebAssembly). Install tries native first and falls
 * to WebAssembly only when the library would not START (`../native/install.ts`).
 */
export class ReplyVoiceEngine implements ReplyVoiceApi {
  private installing: Promise<void> | undefined;
  /** Removes running now: their files are going away, so no load starts. */
  private removals = 0;
  /** The Removes running now, over when their files are gone: an Install pressed meanwhile begins after them. */
  private removing: Promise<unknown> | undefined;
  /** A voice that is still freeing its model, or a cut-off load that has not landed: the next load and a Remove wait for it. */
  private retiring: Promise<void> | undefined;
  /** Stops the running Install (the person's Cancel): its downloads end, and what it added is deleted. */
  private installAbort: AbortController | undefined;
  /** As the speech engine's: this Install's own test may wait for the other one's to end. */
  private testing: TestWait | undefined;
  private waitsForTest = false;
  /** Said beside a working voice after an Install of it was cancelled or did not finish (cleared by the next Install). */
  private cancelNote: string | undefined;
  private doneBytes = 0;
  private failure: VoiceFailure | undefined;
  private selfTest: ReplyVoiceSelfTest | undefined;
  private loaded: Loaded | undefined;
  private loading: Promise<Loaded> | undefined;
  private cancelIdle: (() => void) | undefined;
  /** How many open voice streams keep the voice in memory: while any is open the idle timer does not run. */
  private holds = 0;
  /** What the streams that hold the voice do when it made room for hearing: they ask for it anew. */
  private readonly onGone = new Set<() => void>();
  /** Bumped by every {@link unload}: a load that began before it is superseded and ends its own thread. */
  private generation = 0;
  /** Why the native library is not what runs, once this process saw it fail; forgotten at a restart (the files are then gone or tried again). */
  private get nativeFailure(): string | undefined {
    return this.nativeReason;
  }
  /** A new reason is a start that failed until its site says otherwise (`nativeCause`, set right after). */
  private set nativeFailure(reason: string | undefined) {
    this.nativeReason = reason;
    this.nativeCause = 'start';
    this.nativeError = undefined;
  }
  private nativeReason: string | undefined;
  /** What the load behind {@link nativeFailure} threw, for a proof that met the slower engine in its place: whose fault it was is read from it. */
  private nativeError: unknown;
  private nativeCause: 'start' | 'stopped' = 'start';
  /** Why the fast engine would not start during the Install that is running now: only the failure detail of THAT Install reads it. */
  private nativeUnavailable: string | undefined;
  /** Which engine the last self-test proved: a measurement of another engine is never shown beside the one that runs now. */
  private selfTestKind: RuntimeKind | undefined;
  /** The native host's stops since a call last succeeded: a few in a row give the voice up for the WebAssembly one. */
  private readonly stops = new StopLedger();
  /** What an install in flight is fetching, so the progress bar's total follows a fall to WebAssembly. */
  private installKind: RuntimeKind | undefined;

  /** The highest speed this computer makes speech at without holes, measured over the latest lines. */
  private readonly keepUp = new KeepUp();
  /** The loads that have spoken: the first piece after a load carries its warm-up and says nothing of the computer's speed. */
  private readonly begun = new WeakSet<Loaded>();
  /** The line that measures a slow machine again, while it is being made. */
  private measuring: Promise<void> | undefined;

  constructor(private readonly parts: ReplyEngineParts) {}

  private get catalog(): readonly ReplyFile[] {
    return this.parts.catalog ?? REPLY_FILES;
  }

  /** What only the native engine reads: the fp32 model and the library. Empty when this machine has no native build. */
  private get nativeOnly(): readonly EngineFile[] {
    const target = this.parts.native?.target;
    return target === undefined ? [] : [this.parts.nativeModel ?? REPLY_NATIVE_MODEL, ...target.files];
  }

  private get nativeAddonFiles(): readonly EngineFile[] {
    return this.parts.native?.target?.files ?? [];
  }

  private get shared(): readonly EngineFile[] {
    return this.catalog.filter(file => (REPLY_SHARED_ROLES as readonly string[]).includes(file.role));
  }

  /** The WebAssembly engine's files that the native engine does not read: its int8 model and its runtime. */
  private get wasmOnly(): readonly EngineFile[] {
    return this.catalog.filter(file => !(REPLY_SHARED_ROLES as readonly string[]).includes(file.role));
  }

  /** Empty when this machine has no native build: then there is no native set to be ready. */
  private get nativeSet(): readonly EngineFile[] {
    return this.nativeOnly.length === 0 ? [] : [...this.shared, ...this.nativeOnly];
  }

  private async has(files: readonly EngineFile[]): Promise<boolean> {
    return files.length > 0 && (await missingOf(this.parts.files, files)).length === 0;
  }

  /** The engine the files on disk make ready, or `undefined` when neither set is complete. */
  private async installedKind(): Promise<RuntimeKind | undefined> {
    if (this.nativeFailure === undefined && (await this.has(this.nativeSet))) return 'native';
    if (await this.has(this.catalog)) return 'wasm';
    return undefined;
  }

  private planOf(kind: RuntimeKind): readonly EngineFile[] {
    return kind === 'native' ? this.nativeSet : this.catalog;
  }

  private async bytesPresent(files: readonly EngineFile[]): Promise<number> {
    let total = 0;
    for (const file of files) if ((await this.parts.files.size(file)) === file.bytes) total += file.bytes;
    return total;
  }

  /** Why the fast native engine is not the one that runs, when it was tried and failed here. */
  private nativeWhy(): string | undefined {
    const why = this.nativeFailure ?? this.nativeUnavailable;
    return why === undefined ? undefined : `The fast native engine could not start on ${this.parts.machine()} (${why})`;
  }

  /** What runs, as ONE quiet sentence with no engine failure text in it; the raw reason is `detail` (behind the (i)) and in the log. */
  private runtimeOf(kind: RuntimeKind, upgradeBytes: number | undefined): VoiceRuntime {
    const machine = this.parts.machine();
    const stopped = this.stops.latest;
    if (kind === 'native') {
      const threads = this.parts.native?.threads() ?? 1;
      return {
        kind,
        threads,
        sentence:
          stopped !== undefined
            ? `The voice stopped on ${machine} for a moment. It starts again the next time it is needed.`
            : FAST_VOICE,
        ...detailOf([
          stopped === undefined ? undefined : `The fast native engine stopped: ${stopped}`,
          `The fast native engine runs on up to ${threads} ${threads === 1 ? 'thread' : 'threads'}.`,
        ]),
      };
    }
    const native = this.parts.native;
    const reason =
      native === undefined
        ? undefined
        : native.target === undefined
          ? `There is no native engine for ${native.platform}`
          : this.nativeWhy();
    return {
      kind,
      threads: 1,
      sentence: slowVoice({
        gaveUp: this.nativeFailure === undefined ? undefined : this.nativeCause,
        installable: upgradeBytes !== undefined,
        nothingHere: native === undefined || native.target === undefined,
      }),
      ...detailOf([reason]),
      ...(upgradeBytes === undefined ? {} : { upgradeBytes }),
    };
  }

  async view(): Promise<ReplyVoiceView> {
    const installed = await this.installedKind();
    const kind = this.installing === undefined ? installed : undefined;
    // The plan whose size the person sees: the one running, the one being fetched, else the one Install would fetch.
    const plan = this.planOf(
      this.installing !== undefined && this.installKind !== undefined
        ? this.installKind
        : (installed ?? (this.parts.native?.target === undefined ? 'wasm' : 'native')),
    );
    const sizeBytes = plan.reduce((sum, file) => sum + file.bytes, 0);
    const present = await this.bytesPresent(plan);
    // The fast voice stopped (or would not start) and the built-in one is not there either: a voice that needs attention, not "Not installed".
    const failure =
      this.failure ??
      (this.installing === undefined &&
      installed === undefined &&
      this.nativeFailure !== undefined &&
      (await this.has(this.nativeSet))
        ? this.strandedFailure()
        : undefined);
    const state =
      this.installing !== undefined
        ? 'installing'
        : failure !== undefined
          ? 'failed'
          : kind !== undefined
            ? 'ready'
            : 'not_installed';
    const upgradable =
      kind === 'wasm' && this.parts.native?.target !== undefined && this.nativeFailure === undefined
        ? (await missingOf(this.parts.files, this.nativeSet)).reduce((sum, file) => sum + file.bytes, 0) || undefined
        : undefined;
    const asked = this.parts.speed?.() ?? 1;
    const keeps = this.keepUp.speedFor(asked);
    const slow =
      kind !== undefined && state === 'ready' && ((await this.parts.pace?.of(this.voiceOf(kind))) ?? 'fast') !== 'fast';
    return {
      state,
      machine: this.parts.machine(),
      label: REPLY_LABEL,
      sizeBytes,
      doneBytes: state === 'installing' ? Math.max(this.doneBytes, present) : present,
      loaded: this.loaded !== undefined && this.loading === undefined,
      ...(state === 'installing' && this.waitsForTest ? { waiting: true } : {}),
      ...(failure !== undefined && state === 'failed' ? { failure } : {}),
      ...(this.selfTest !== undefined && state === 'ready' && this.selfTestKind === kind
        ? { selfTest: this.selfTest }
        : {}),
      ...(kind !== undefined && state === 'ready' ? { runtime: this.noted(this.runtimeOf(kind, upgradable)) } : {}),
      ...(state === 'ready' && keeps < asked ? { keepsUpTo: keeps } : {}),
      ...(slow ? { tooSlow: true as const } : {}),
    };
  }

  /** What was measured, for `pace.ts`: the engine, its model and its threads. Another one of any is another voice. */
  private voiceOf(kind: RuntimeKind): string {
    const model =
      kind === 'native'
        ? (this.parts.nativeModel ?? REPLY_NATIVE_MODEL)
        : this.catalog.find(file => file.role === 'model');
    return [kind, model?.sha256.slice(0, 12) ?? '', kind === 'native' ? (this.parts.native?.threads() ?? 1) : 1].join(
      '/',
    );
  }

  /** The better of two short lines nobody hears: the first one after a load carries the warm-up. */
  private async quietLine(loaded: Loaded): Promise<ReplyVoiceSelfTest> {
    let best: ReplyVoiceSelfTest | undefined;
    for (let line = 0; line < 2; line += 1) {
      const spoken = await this.speakOn(loaded, TEST_LINE);
      const audioMs = (spoken.samples.length / 16_000) * 1000;
      const realTimeFactor = audioMs === 0 ? 0 : spoken.speakMs / audioMs;
      if (best === undefined || realTimeFactor < best.realTimeFactor)
        best = {
          loadMs: loaded.loadMs,
          speakMs: spoken.speakMs,
          audioMs,
          realTimeFactor,
          memoryMb: loaded.memoryMb,
        };
    }
    this.begun.add(loaded);
    return best as ReplyVoiceSelfTest;
  }

  /** A machine that was too slow a while ago is measured again before it speaks; one that still is refuses. One line for all who ask. */
  private async stillSlow(loaded: Loaded): Promise<void> {
    const { pace } = this.parts;
    if (pace === undefined) return;
    this.measuring ??= (async () => {
      const voice = this.voiceOf(loaded.kind);
      const known = await pace.of(voice);
      if (known === 'fast') return;
      if (known === 'due' && (await pace.measured(voice, (await this.quietLine(loaded)).realTimeFactor))) return;
      throw new VoiceEngineError('too_slow', TOO_SLOW);
    })().finally(() => {
      this.measuring = undefined;
    });
    await this.measuring;
  }

  /** What Settings says when the fast voice was given up on and the built-in one is not installed to take over. */
  private strandedFailure(): VoiceFailure {
    return {
      code: 'load_failed',
      sentence: `The reply voice could not start on ${this.parts.machine()}. Try again.`,
      ...detailOf([this.nativeWhy()]),
    };
  }

  private noted(runtime: VoiceRuntime): VoiceRuntime {
    return this.cancelNote === undefined ? runtime : { ...runtime, sentence: `${runtime.sentence} ${this.cancelNote}` };
  }

  async install(): Promise<ReplyVoiceView> {
    if (this.installing === undefined) {
      const wasReady = this.failure === undefined;
      this.failure = undefined;
      this.cancelNote = undefined;
      this.doneBytes = 0;
      this.installKind = this.parts.native?.target === undefined ? 'wasm' : 'native';
      const abort = new AbortController();
      this.installAbort = abort;
      const before: { whole?: ReadonlySet<string> } = {};
      const run = this.runInstall(wasReady, abort.signal, before)
        .catch(async (error: unknown) => {
          if (error instanceof VoiceEngineError && error.code === 'cancelled') {
            await this.settleCancelled(before.whole);
            return;
          }
          const code = installCodeOf(error);
          this.failure = {
            code,
            sentence:
              (code === 'no_disk' || code === 'no_memory') && error instanceof Error
                ? error.message
                : code === 'write_failed' && wasStopped(error)
                  ? madeRoom(error)
                    ? INSTALL_MADE_ROOM
                    : STOPPED_WHILE_SAVING
                  : SENTENCES[code],
            // What the engine itself said (a library name, a path) waits behind the (i), with why the fast engine is not the one that runs.
            ...detailOf([
              error instanceof VoiceEngineError && error.cause === undefined ? undefined : reasonOf(error),
              this.nativeWhy(),
            ]),
          };
          this.parts.log.warn('voice.reply.install_failed', { code });
        })
        .finally(() => {
          this.nativeUnavailable = undefined;
          this.installing = undefined;
          this.installKind = undefined;
          this.installAbort = undefined;
        });
      // As the speech engine's: whoever waits for it hears how it went, and it is no error of the daemon's.
      run.catch(() => undefined);
      this.installing = run;
    }
    return await this.view();
  }

  /**
   * The person's Cancel: stops the download where it is, WAITS until the Install has really ended (the file being written is
   * dropped, not left half saved), and answers the machine's state then. With no Install running it changes nothing.
   */
  async cancelInstall(): Promise<ReplyVoiceView> {
    this.installAbort?.abort();
    await this.installing;
    return await this.view();
  }

  /**
   * Ends an Install the person cancelled: the files it saved are deleted (only those: what was whole before it began stays). A
   * working voice stays READY and says so; with none, the Install ends as the one sentence that says it was cancelled.
   */
  private async settleCancelled(before: ReadonlySet<string> | undefined): Promise<void> {
    this.parts.log.info('voice.reply.install_cancelled', {});
    await this.unload();
    await this.landed();
    // Cancelled before it was known what was there already: then nothing was fetched yet, and nothing is deleted.
    if (before !== undefined)
      await removeAdded(this.parts.files, [...new Set([...this.catalog, ...this.nativeOnly])], before);
    if ((await this.installedKind()) === undefined) this.failure = { code: 'cancelled', sentence: CANCELLED_SENTENCE };
    else this.cancelNote = 'You cancelled it. The voice you already had was kept.';
  }

  private async runInstall(
    wasReady: boolean,
    signal: AbortSignal,
    before: { whole?: ReadonlySet<string> },
  ): Promise<void> {
    if (this.removing !== undefined) await this.removing;
    throwIfCancelled(signal);
    const whole = await wholeRoles(this.parts.files, [...new Set([...this.catalog, ...this.nativeOnly])]);
    before.whole = whole;
    const worked = wasReady ? await this.installedKind() : undefined;
    throwIfCancelled(signal);
    const { files, http } = this.parts;
    const count = (received: number): void => {
      this.doneBytes += received;
    };
    const fetchSet = async (set: readonly EngineFile[]): Promise<void> =>
      await installFiles(http, files, count, set, signal);
    if (this.parts.native?.target === undefined) {
      await fetchSet(this.catalog);
      throwIfCancelled(signal);
      await this.proveItSpeaks('wasm');
      throwIfCancelled(signal); // the proof ends by unloading, which can take seconds: a Cancel in them is still a Cancel
      return;
    }
    // A voice that is loaded (the normal case: the WebAssembly one) is ended first, so the proof below loads the NATIVE engine
    // rather than finding the running WebAssembly thread and mistaking that for a native engine that would not start.
    await this.unload();
    // The room for the whole native plan is asked for before anything is downloaded, not file by file as it goes.
    await ensureRoom(files, await missingOf(files, this.nativeSet));
    this.nativeFailure = undefined;
    this.stops.clear();
    const result = await installNativeFirst({
      worked: worked === 'native',
      fetchAddon: async () => {
        // The library (and the unrelated bytes already there) count toward the bar; the model follows.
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
        await this.proveItSpeaks(kind);
        throwIfCancelled(signal);
      },
      retrying: reason => this.parts.log.warn('voice.reply.native_retry', { reason }),
      unavailable: reason => {
        // Kept NOW, before the built-in voice is fetched: a download that then fails must still carry why the fast one is not running. It is not
        // the engine's failure yet: a Cancel after this leaves the fast engine exactly as it was.
        this.nativeUnavailable = reason;
        this.parts.log.warn('voice.reply.native_unavailable', { reason });
      },
      dropNative: async () => {
        await this.unload();
        await this.landed();
        // The files may be a working engine's from before: a cancelled Install never deletes them.
        throwIfCancelled(signal);
        for (const file of this.nativeOnly) if (!whole.has(file.role)) await files.remove(file);
      },
      dropWasm: async () => {
        for (const file of this.wasmOnly) await files.remove(file);
      },
    }).catch((error: unknown) => {
      // An engine that worked stays given up only when it was at fault itself; a Cancel, or anything else, leaves it to be tried at its next use.
      if (worked === 'native') this.nativeFailure = signal.aborted ? undefined : this.nativeUnavailable;
      throw error;
    });
    if (result.kept !== undefined) {
      this.nativeFailure = undefined; // what the failed proof noted against it is taken back: it is judged again at its next use
      throwIfCancelled(signal);
      this.parts.log.warn('voice.reply.install_failed', { code: 'load_failed', reason: result.kept });
      this.cancelNote = 'The last Install did not finish: the voice you already had was kept.';
      return;
    }
    if (result.reason !== undefined) this.nativeFailure = result.reason;
  }

  /** Resolves when the running install has ended (a test and the route's own follow-up wait on it). */
  async settled(): Promise<void> {
    await this.installing;
  }

  /** Loads the native library alone in a worker of its own: whether this machine can run it, before the model is fetched. */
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
      this.parts.log.info('voice.reply.native_probe', { version: reply.version });
    } catch (error) {
      asUnavailable(error);
    } finally {
      await thread.terminate();
    }
  }

  /**
   * Install ends by loading once and speaking one short line to nobody: "Ready" means it ran, and the numbers it measured
   * are what the settings page shows. The voice is then UNLOADED again, pass or fail: the proof is not a use. A NATIVE proof
   * that could not load or speak says so as {@link NativeUnavailable}, which sends the install to WebAssembly.
   */
  private async proveItSpeaks(kind: RuntimeKind): Promise<void> {
    try {
      // A native proof starts from nothing loaded: a voice woken meanwhile (it would be WebAssembly) is not the engine on trial.
      if (kind === 'native') await this.unload();
      this.testing = {
        signal: this.installAbort?.signal,
        waits: now => {
          this.waitsForTest = now;
        },
      };
      const loaded = await this.ensureLoaded().catch((error: unknown) => {
        // The slower engine beside it was tried inside that load and failed as well: this proof still answers for the native one.
        throw kind === 'native' && this.nativeError !== undefined ? this.nativeError : error;
      });
      if (kind === 'native' && loaded.kind !== 'native')
        throw new NativeUnavailable(this.nativeFailure ?? 'the native engine did not start', {
          cause: this.nativeError,
        });
      this.selfTest = await this.quietLine(loaded);
      this.selfTestKind = loaded.kind;
      await this.parts.pace?.proved(this.voiceOf(loaded.kind), this.selfTest.realTimeFactor);
      this.parts.log.info('voice.reply.ready', { ...this.selfTest, engine: loaded.kind });
    } catch (error) {
      if (this.installAbort?.signal.aborted === true) throw cancelledError();
      if (kind === 'native') asUnavailable(error);
      throw error;
    } finally {
      this.testing = undefined;
      await this.unload('tested');
    }
  }

  async remove(): Promise<ReplyVoiceView> {
    if (this.installing !== undefined) throw new VoiceEngineError('not_ready', 'Wait for the install to finish first.');
    this.removals += 1;
    const gone = (async (): Promise<void> => {
      try {
        await this.unload('removed');
        await this.landed();
        for (const file of new Set([...this.catalog, ...this.nativeOnly])) await this.parts.files.remove(file);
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
    this.nativeFailure = undefined;
    this.stops.clear();
    return await this.view();
  }

  async warm(when?: { readonly early: true } | { readonly anyway: true }): Promise<void> {
    if (when !== undefined && 'anyway' in when) {
      await this.ensureLoaded();
      return;
    }
    // Known to be too slow: nothing is loaded for a call it will not speak in.
    const kind = await this.installedKind();
    if (kind !== undefined && (await this.parts.pace?.of(this.voiceOf(kind))) === 'slow')
      throw new VoiceEngineError('too_slow', TOO_SLOW);
    await this.stillSlow(await this.ensureLoaded(when?.early));
  }

  async speak(text: string): Promise<ReplySpeech> {
    const loaded = await this.ensureLoaded();
    try {
      const speed = this.keepUp.speedFor(this.parts.speed?.() ?? 1);
      const spoken = await this.speakOn(loaded, text, speed);
      const normalMs = (spoken.samples.length / 16) * speed;
      this.keepUp.note(spoken.speakMs, normalMs);
      if (this.holds > 0 && this.begun.has(loaded))
        this.parts.pace?.note(this.voiceOf(loaded.kind), spoken.speakMs, normalMs);
      this.begun.add(loaded);
      // Which voice spoke and for how many seconds, numbers only: what was said never reaches a log.
      this.parts.log.info('voice.reply.spoke', {
        engine: loaded.kind,
        seconds: Math.round(spoken.speakMs / 10) / 100,
        audioSeconds: Math.round((spoken.samples.length / 16_000) * 100) / 100,
        speed,
      });
      return { ...spoken, engine: loaded.kind, pace: speed };
    } finally {
      this.touch();
    }
  }

  /**
   * `speed` is 1.0 for the install's own proof: its measured "× the time it lasts" is the voice's, whatever the setting. Slower than normal is
   * the model's own speed; faster is the finished sound made shorter, because the model leaves words out (`stretch.ts`).
   */
  private async speakOn(loaded: Loaded, text: string, speed = 1): Promise<ReplySpeech> {
    const reply = await loaded.thread.call({
      kind: 'speak',
      text,
      speaker: REPLY_SPEAKER_ID,
      ...(speed < 1 ? { speed } : speed > 1 ? { stretch: speed } : {}),
    });
    if (reply.kind !== 'speak') throw new VoiceEngineError('load_failed', SENTENCES.load_failed);
    this.stops.clear();
    // A count and a reason only: what was said never reaches a log.
    if ((reply.unspoken ?? 0) > 0)
      this.parts.log.warn('voice.reply.unspoken', {
        words: reply.unspoken ?? 0,
        reason: reply.samples.length === 0 ? UNSPOKEN_LINE : UNSPOKEN_WORDS,
      });
    return { samples: reply.samples, speakMs: reply.speakMs };
  }

  /** Ends the thread now, freeing its memory (an Install asks for it, unless `why` says otherwise). A load still in flight is SUPERSEDED: it ends its own thread when it lands. */
  async unload(why: LetGo = 'install'): Promise<void> {
    this.generation += 1;
    this.cancelIdle?.();
    this.cancelIdle = undefined;
    const before = this.retiring;
    const loaded = this.loaded;
    const landing = this.loading;
    this.loaded = undefined;
    this.loading = undefined;
    const ending = (async (): Promise<void> => {
      // A native engine is asked to free its models first: a thread that is only ended keeps them (see `collectNative`).
      if (loaded?.kind === 'native') await this.release(loaded.thread);
      await loaded?.thread.terminate(why);
    })();
    if (loaded?.kind === 'native') this.retire(ending);
    // A load that is still under way cannot be ended here: the next one waits until it has landed and ended itself.
    if (landing !== undefined) this.retire(this.atMost(landing));
    // One that was already ending is waited for too: whoever unloads may delete the files it still has open.
    await Promise.all([ending, before]);
  }

  /** Holds the next load (and a Remove) back until `ending` is through: two models are never held at once. */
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

  /** Asks the thread to let go of the native handles, and waits for that (or the clock) before the thread is ended. */
  private async release(thread: ReplyThread): Promise<void> {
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

  /** A native host ended on its own: said in Settings, and after too many in a row the slower voice takes over. */
  private noteStopped(reason: string): void {
    this.parts.log.warn('voice.reply.native_stopped', { reason });
    if (this.stops.note(reason)) {
      this.nativeFailure = `it stopped ${MAX_CONSECUTIVE_STOPS} times in a row; the last time ${reason}`;
      this.nativeCause = 'stopped';
      this.parts.log.warn('voice.reply.native_given_up', { reason: this.nativeFailure });
    }
  }

  /**
   * Keeps the voice loaded while a voice stream is open, so the first line after a quiet spell does not pay the 1.4–2.8 s load.
   * The returned function lets go (once); its idle time (`stay.ts`) starts from then. `gone`: the voice made room for hearing meanwhile.
   */
  hold(gone?: () => void): () => void {
    this.holds += 1;
    if (gone !== undefined) this.onGone.add(gone);
    this.cancelIdle?.();
    this.cancelIdle = undefined;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (gone !== undefined) this.onGone.delete(gone);
      this.holds -= 1;
      if (this.holds > 0) return;
      if (this.loaded !== undefined) this.touch();
      void this.parts.pace?.called();
    };
  }

  /** Nothing used it just now: it leaves after `after` from here (`stay.ts`). */
  rest(after: Duration): void {
    if (this.loaded !== undefined) this.touch(after);
  }

  /**
   * Hearing needs the room (`room-keeper.ts` asks only when no other stream is open). A voice that is loading or on trial by an Install is not
   * resting. It ends with `pick`: what it leaves behind in the voice host goes with the host.
   */
  async giveWay(): Promise<boolean> {
    if (this.loaded === undefined || this.loading !== undefined || this.installing !== undefined) return false;
    this.parts.log.info('voice.reply.gave_way');
    await this.unload('pick');
    for (const gone of [...this.onGone]) gone();
    return true;
  }

  private touch(after: Duration = this.parts.idle?.() ?? IDLE_UNLOAD): void {
    this.cancelIdle?.();
    this.cancelIdle = undefined;
    if (this.holds > 0) return;
    this.cancelIdle = this.parts.clock.after(after, () => {
      this.cancelIdle = undefined;
      this.parts.log.info('voice.reply.idle_unload');
      this.unload('idle').catch(() => undefined);
    });
  }

  /** Resolves once no voice is still freeing its model: a load asked for now begins at once. */
  async freed(): Promise<void> {
    while (this.retiring !== undefined) await this.retiring;
  }

  private async ensureLoaded(early = false): Promise<Loaded> {
    // What is still ending is waited for first, so that nothing is awaited between the question below and the load it lets in.
    while (this.retiring !== undefined) await this.retiring;
    if (this.removals > 0 || (early && this.installing !== undefined))
      throw new VoiceEngineError('not_ready', 'The reply voice is being installed or removed on this machine.');
    if (this.loaded !== undefined) {
      this.touch();
      return this.loaded;
    }
    if (this.loading === undefined) {
      const run: Promise<Loaded> = this.load().finally(() => {
        // Only the load that is still current clears it: a superseded one finishing must not hide a newer one.
        if (this.loading === run) this.loading = undefined;
      });
      this.loading = run;
    }
    const loaded = await this.loading;
    this.touch();
    return loaded;
  }

  private async load(): Promise<Loaded> {
    const generation = this.generation;
    const notInstalled = (): VoiceEngineError =>
      new VoiceEngineError('not_ready', 'The reply voice is not installed on this machine yet.');
    const native = this.nativeFailure === undefined && (await this.has(this.nativeSet));
    if (native) {
      try {
        return await this.loadWith('native', generation);
      } catch (error) {
        // A load that was given up says nothing about the engine that has taken its place: only the current one is blamed.
        if (generation !== this.generation) throw new VoiceEngineError('not_ready', SUPERSEDED);
        // The native library failed to start here: the WebAssembly files, when they are there, carry on.
        if (error instanceof VoiceEngineError && (error.code === 'not_ready' || error.code === 'no_memory'))
          throw error;
        // A host that STOPPED (a crash, a deadline) is given another start at the next use, until it has stopped too often in a row.
        if (wasStopped(error) && this.nativeFailure === undefined) throw error;
        this.nativeFailure ??= reasonFor(error);
        this.nativeError = error;
        this.parts.log.warn('voice.reply.native_failed', { reason: this.nativeFailure });
        if (!(await this.has(this.catalog))) throw error;
      }
    }
    if (!(await this.has(this.catalog))) throw notInstalled();
    return await this.loadWith('wasm', generation);
  }

  private async loadWith(kind: RuntimeKind, generation: number): Promise<Loaded> {
    const files = this.parts.files;
    const role = (name: string): EngineFile => {
      const found = (kind === 'native' ? this.nativeSet : this.catalog).find(candidate => candidate.role === name);
      if (found === undefined)
        throw new VoiceEngineError('not_ready', 'The reply voice is not installed on this machine yet.');
      return found;
    };
    const model = kind === 'native' ? (this.parts.nativeModel ?? REPLY_NATIVE_MODEL) : role('model');
    const paths = {
      model: files.pathOf(model),
      voices: files.pathOf(role('voices')),
      tokens: files.pathOf(role('tokens')),
      lexicon: files.pathOf(role('lexicon')),
    };
    let call: Parameters<ReplyThread['call']>;
    if (kind === 'native') {
      // EVERY native load re-hashes the addon and both shared libraries (about 0.1 s next to the model load): the files sit
      // in a folder other programs of this user can write, and what is hashed here is what is loaded next.
      const bad = await files.verify(this.nativeSet);
      if (bad.length > 0) {
        // Not the pinned bytes: not loaded, and deleted, so the next Install fetches them again.
        for (const file of bad) await files.remove(file);
        throw new VoiceEngineError('hash_mismatch', SENTENCES.hash_mismatch);
      }
      const addon = role(NATIVE_ADDON_ROLE);
      call = [
        {
          kind: 'load',
          engine: 'native',
          addon: files.pathOf(addon),
          threads: this.parts.native?.threads() ?? 1,
          paths,
        },
      ];
    } else {
      const runtimeFile = role('runtime');
      // The worker reads the runtime itself (hashing the bytes it loads); the model, voices and lexicon are read by path inside
      // it. Every file of the plan is hashed before any of it is used.
      const bad = await files.verify(this.catalog);
      if (bad.length > 0) {
        for (const file of bad) await files.remove(file);
        throw new VoiceEngineError('hash_mismatch', SENTENCES.hash_mismatch);
      }
      call = [
        {
          kind: 'load',
          engine: 'wasm',
          runtime: { path: files.pathOf(runtimeFile), bytes: runtimeFile.bytes, sha256: runtimeFile.sha256 },
          paths,
        },
      ];
    }
    const loaded = await this.parts.room?.(kind === 'native' ? 'reply-native' : 'reply-wasm', this.testing);
    if (generation !== this.generation) {
      loaded?.();
      throw new VoiceEngineError('not_ready', SUPERSEDED);
    }
    const thread = startedOr(loaded, () => this.parts.start(kind));
    thread.onEnd(stopped => {
      if (this.loaded?.thread === thread) {
        this.loaded = undefined;
        this.loading = undefined;
      }
      if (stopped !== undefined && kind === 'native') this.noteStopped(stopped);
    });
    try {
      const reply = await thread.call(...call);
      if (reply.kind !== 'load') throw new Error('unexpected reply');
      if (generation !== this.generation) {
        if (kind === 'native') await this.release(thread);
        await thread.terminate();
        throw new VoiceEngineError('not_ready', SUPERSEDED);
      }
      this.loaded = { thread, kind, loadMs: reply.loadMs, memoryMb: reply.memoryMb };
      this.parts.log.info('voice.reply.loaded', {
        loadMs: Math.round(reply.loadMs),
        memoryMb: reply.memoryMb,
        engine: kind,
      });
      return this.loaded;
    } catch (error) {
      if (error instanceof VoiceEngineError && error.code === 'not_ready') throw error;
      await thread.terminate();
      this.parts.log.warn('voice.reply.load_error', {
        reason: String((error as Error)?.message ?? error).slice(0, 400),
        engine: kind,
      });
      throw new VoiceEngineError('load_failed', SENTENCES.load_failed, { cause: error });
    } finally {
      loaded?.();
    }
  }
}

/** The one line that says why a native start failed (a refused hash or the loader's own words). */
const reasonFor = (error: unknown): string =>
  error instanceof VoiceEngineError && error.code === 'hash_mismatch'
    ? 'its saved files were not the pinned ones, so they were deleted'
    : reasonOf(error);
