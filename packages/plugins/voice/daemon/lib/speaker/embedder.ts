import type { Clock } from '@ferretry/kernel/contract';
import { type Duration, minutes, seconds } from '@ferretry/std';
import { VoiceEngineError } from '../../../contract/index.ts';
import type { SpeakerAvailability, SpeakerEmbedder } from '../../../contract/speaker.ts';
import { IDLE_UNLOAD } from '../engine/stay.ts';
import { installFiles } from '../engine/installer.ts';
import type { EngineFile } from '../engine/catalog.ts';
import type { EngineCompanion, EnginePathsPort, HttpPort, LetGo } from '../engine/ports.ts';
import { NATIVE_ADDON_ROLE, type NativeParts } from '../native/catalog.ts';
import { reasonOf } from '../native/install.ts';
import { MAX_CONSECUTIVE_STOPS, StopLedger, wasStopped } from '../native/stopped.ts';
import { SPEAKER_MODEL, SPEAKER_NOTICE, SPEAKER_SENTENCES } from './catalog.ts';
import { SPEAKER_MAX_SAMPLES, SPEAKER_MIN_SAMPLES, type SpeakerThread } from './protocol.ts';

/** How long a model that would not download is left alone before the next use tries again. */
const FETCH_RETRY = minutes(10);

/** How long the thread is given to let go of its native handles before it is ended regardless. */
const RELEASE_WAIT = seconds(8);

/** A download ended on purpose (the speech engine was removed under it). */
const wasCancelled = (error: unknown): boolean => error instanceof VoiceEngineError && error.code === 'cancelled';

/** Refused when the machine cannot make voiceprints: the sentence is the one voice mode says. It never carries audio. */
class SpeakerUnavailable extends Error {
  constructor(
    sentence: string,
    /** Set when only the model file is missing. */
    readonly why?: 'downloading' | 'not_downloaded',
  ) {
    super(sentence);
    this.name = 'SpeakerUnavailable';
  }
}

export interface SpeakerEmbeddingParts {
  readonly http: HttpPort;
  readonly clock: Pick<Clock, 'after'>;
  /** How long it stays in memory after a use, asked at each one (`stay.ts`). Absent: {@link IDLE_UNLOAD}. */
  readonly idle?: () => Duration;
  /** The speech engine's folder: the native library (addon and its two shared libraries) is read from there. Nothing is written to it. */
  readonly engineFiles: EnginePathsPort;
  /** This feature's own folder: the voiceprint model. */
  readonly files: EnginePathsPort;
  /** This machine's pinned native library and thread budget. Absent, or without a target: no speaker recognition here. */
  readonly native?: NativeParts;
  /** Starts the speaker thread (a channel of the voice host, so a fault in the native library ends the host and not the daemon). */
  readonly start: () => SpeakerThread;
  /** Asked right before the model is loaded; refuses when it does not fit beside the call (`room-keeper.ts`). What it answers is called when the load is over. */
  readonly room?: () => Promise<() => void>;
  /** The voiceprint model's pin. Absent: the real one (a suite names a tiny one). */
  readonly model?: EngineFile;
  /** Threads the extractor may use. One is enough for turn-length audio (measured: 15 ms per second of audio). */
  readonly threads?: number;
  readonly log: {
    info(message: string, fields?: Readonly<Record<string, string | number | boolean | null | undefined>>): void;
    warn(message: string, fields?: Readonly<Record<string, string | number | boolean | null | undefined>>): void;
  };
}

interface Loaded {
  readonly thread: SpeakerThread;
  readonly dim: number;
}

/**
 * THE MACHINE'S SPEAKER EMBEDDER (contract/speaker.ts): TitaNet-small on the native sherpa-onnx library, in a worker thread of
 * the voice host of its own, so a voiceprint is made IN PARALLEL with Parakeet decoding. It loads on the first use and is ended
 * after the speech engine's own idle time ({@link IDLE_UNLOAD}), releasing its native handles first (a thread that is only ended
 * keeps them: see `collectNative`).
 *
 * THE MODEL FILE is fetched by this class itself, in the background, whenever the native speech engine is installed and the file
 * is not: right after an Install (the speech engine tells it) and at the first use otherwise. That one rule serves a fresh
 * machine and one that installed speech before this file existed alike, with no full reinstall; while it downloads, `available()`
 * says so (not ok) and voice mode hears every voice until the file is here ({@link settled}). It is pinned by size and SHA-256 and re-hashed (or proved
 * by the verified memo) before every load, like every model file.
 */
export class SpeakerEmbedding implements SpeakerEmbedder, EngineCompanion {
  private loaded: Loaded | undefined;
  private loading: Promise<Loaded> | undefined;
  private fetching: Promise<void> | undefined;
  /** Set after a failed download, cleared by the clock: no retry storm. */
  private fetchHold = false;
  private fetchFailed = false;
  /** Ends the download in flight (Remove): a model must not land after the engine was removed. */
  private fetchAbort: AbortController | undefined;
  private cancelIdle: (() => void) | undefined;
  /** Bumped by every {@link unload}: a load that began before it is superseded and ends its own thread. */
  private generation = 0;
  /** Why the extractor is not what runs, once this process saw it fail; forgotten at a restart. */
  private failure: string | undefined;
  private readonly stops = new StopLedger();

  constructor(private readonly parts: SpeakerEmbeddingParts) {}

  async available(): Promise<SpeakerAvailability> {
    try {
      await this.ensureLoaded();
      return { ok: true };
    } catch (error) {
      if (!(error instanceof SpeakerUnavailable)) return { ok: false, sentence: SPEAKER_SENTENCES.load };
      return { ok: false, sentence: error.message, ...(error.why === undefined ? {} : { why: error.why }) };
    }
  }

  async embed(samples: Float32Array): Promise<Float32Array> {
    if (samples.length < SPEAKER_MIN_SAMPLES || samples.length > SPEAKER_MAX_SAMPLES)
      throw new RangeError('A voiceprint needs between 0.3 and 30 seconds of speech.');
    const { thread } = await this.ensureLoaded();
    this.touch();
    try {
      const reply = await thread.call({ kind: 'embed', samples });
      if (reply.kind !== 'embed') throw new Error('unexpected reply');
      this.stops.clear();
      this.touch();
      return reply.embedding;
    } catch (error) {
      // The worker's sentence is fixed text and a stop's is a plain sentence: neither carries audio.
      throw new SpeakerUnavailable(
        wasStopped(error) ? SPEAKER_SENTENCES.load : 'A voiceprint could not be made from that speech.',
      );
    }
  }

  /** The speech engine's companion (see {@link EngineCompanion}): the pin, the notice shown wherever it is named, and its removal. */
  get model(): EngineFile {
    return this.parts.model ?? SPEAKER_MODEL;
  }

  readonly notice = SPEAKER_NOTICE;

  async bytesOnDisk(): Promise<number> {
    try {
      return (await this.parts.files.size(this.model)) === this.model.bytes ? this.model.bytes : 0;
    } catch {
      return 0;
    }
  }

  /** Remove of the speech engine: ends the thread and any download, then deletes the model (the folder is this feature's own). */
  async remove(): Promise<void> {
    this.fetchAbort?.abort();
    await this.fetching;
    await this.unload('removed');
    await this.parts.files.remove(this.model);
    this.fetchFailed = false;
  }

  /** Starts fetching the model in the background when the native engine is here and the model is not (never waits, never throws). */
  prefetch(): void {
    void this.fetchModel();
  }

  /** Resolves when the running download has ended: a call that began without the lock waits on it. */
  async settled(): Promise<void> {
    await this.fetching;
  }

  /** Ends the thread now, freeing its memory; a later call loads again. A load in flight is superseded and ends its own thread. */
  async unload(why?: LetGo): Promise<void> {
    this.generation += 1;
    this.cancelIdle?.();
    this.cancelIdle = undefined;
    const loaded = this.loaded;
    this.loaded = undefined;
    this.loading = undefined;
    if (loaded === undefined) return;
    await this.release(loaded.thread);
    await loaded.thread.terminate(why);
  }

  private get target(): NonNullable<NativeParts['target']> | undefined {
    return this.parts.native?.target;
  }

  /** Whether the native library's three files are on disk whole (the speech engine's Install put them there). */
  private async nativeInstalled(): Promise<boolean> {
    const target = this.target;
    if (target === undefined) return false;
    for (const file of target.files) if ((await this.parts.engineFiles.size(file)) !== file.bytes) return false;
    return true;
  }

  /** One fetch at a time: every asker gets the one in flight. Never rejects. */
  private fetchModel(): Promise<void> {
    this.fetching ??= this.runFetch().finally(() => {
      this.fetching = undefined;
    });
    return this.fetching;
  }

  private async runFetch(): Promise<void> {
    if (this.fetchHold) return;
    try {
      // Every await is inside the try: a state-port I/O error must be a fetch that failed, never a rejection nobody awaits.
      if (!(await this.nativeInstalled())) return;
      if ((await this.parts.files.size(this.model)) === this.model.bytes) return;
      this.parts.log.info('voice.speaker.fetch', { bytes: this.model.bytes });
      const abort = new AbortController();
      this.fetchAbort = abort;
      try {
        await installFiles(this.parts.http, this.parts.files, () => undefined, [this.model], abort.signal);
      } finally {
        this.fetchAbort = undefined;
      }
      this.fetchFailed = false;
    } catch (error) {
      // A download ended on purpose (Remove) is not a failure and holds nothing.
      if (wasCancelled(error)) return;
      this.fetchFailed = true;
      this.fetchHold = true;
      this.parts.clock.after(FETCH_RETRY, () => {
        // The hold ends and so does the "could not download" verdict: the next use says "downloading" and tries again.
        this.fetchHold = false;
        this.fetchFailed = false;
      });
      this.parts.log.warn('voice.speaker.fetch_failed', { reason: reasonOf(error) });
    }
  }

  private async ensureLoaded(): Promise<Loaded> {
    if (this.loaded !== undefined) return this.loaded;
    if (this.loading === undefined) {
      const generation = this.generation;
      this.loading = this.loadOrUnavailable(generation).finally(() => {
        if (this.generation === generation) this.loading = undefined;
      });
    }
    return await this.loading;
  }

  /**
   * {@link load}, with every failure that is not already a refusal said as one: a state-port I/O error (a size or a hash read of a
   * folder other programs write) must reach the lock as "unavailable", once, and never as a raw rejection that fails a turn. Nothing is
   * remembered: a disk that recovers loads at the next use.
   */
  private async loadOrUnavailable(generation: number): Promise<Loaded> {
    try {
      return await this.load(generation);
    } catch (error) {
      if (error instanceof SpeakerUnavailable) throw error;
      this.parts.log.warn('voice.speaker.load_error', { reason: reasonOf(error).slice(0, 400) });
      throw new SpeakerUnavailable(SPEAKER_SENTENCES.load);
    }
  }

  private async load(generation: number): Promise<Loaded> {
    const { engineFiles, files } = this.parts;
    const target = this.target;
    if (this.parts.native === undefined || target === undefined)
      throw new SpeakerUnavailable(SPEAKER_SENTENCES.platform);
    if (this.failure !== undefined) throw new SpeakerUnavailable(SPEAKER_SENTENCES.load);
    if (!(await this.nativeInstalled())) throw new SpeakerUnavailable(SPEAKER_SENTENCES.native);
    if ((await files.size(this.model)) !== this.model.bytes) {
      // Not on disk (a machine that installed speech before this file existed, or a first Install still fetching): say so, fetch it.
      void this.fetchModel();
      throw this.fetchFailed
        ? new SpeakerUnavailable(SPEAKER_SENTENCES.model, 'not_downloaded')
        : new SpeakerUnavailable(SPEAKER_SENTENCES.downloading, 'downloading');
    }
    // Every load proves the addon, its libraries AND the model against their pins (by the remembered proof when the file is
    // exactly the one proved), because the folders are ones other programs of this user can write. The speech engine's files are
    // never deleted from here: that engine says and fixes its own.
    if ((await engineFiles.verify(target.files)).length > 0) throw new SpeakerUnavailable(SPEAKER_SENTENCES.native);
    if ((await files.verify([this.model])).length > 0) {
      await files.remove(this.model);
      this.parts.log.warn('voice.speaker.refused', {});
      throw new SpeakerUnavailable(SPEAKER_SENTENCES.refused);
    }
    const addon = target.files.find(file => file.role === NATIVE_ADDON_ROLE);
    if (addon === undefined) throw new SpeakerUnavailable(SPEAKER_SENTENCES.platform);
    // Not remembered as a failure: the next call asks again.
    const over = await this.parts.room?.().catch(() => {
      throw new SpeakerUnavailable(SPEAKER_SENTENCES.room);
    });
    try {
      return await this.start(generation, engineFiles.pathOf(addon));
    } finally {
      over?.();
    }
  }

  private async start(generation: number, addon: string): Promise<Loaded> {
    const { files } = this.parts;
    if (generation !== this.generation) throw new SpeakerUnavailable(SPEAKER_SENTENCES.load);
    const thread = this.parts.start();
    thread.onEnd(stopped => {
      if (this.loaded?.thread === thread) {
        this.loaded = undefined;
        this.loading = undefined;
        this.cancelIdle?.();
        this.cancelIdle = undefined;
      }
      if (stopped !== undefined) this.noteStopped(stopped);
    });
    try {
      const reply = await thread.call({
        kind: 'load',
        addon,
        threads: this.parts.threads ?? 1,
        model: { path: files.pathOf(this.model), bytes: this.model.bytes, sha256: this.model.sha256 },
      });
      if (reply.kind !== 'load') throw new Error('unexpected reply');
      if (generation !== this.generation) {
        await this.release(thread);
        await thread.terminate();
        throw new SpeakerUnavailable(SPEAKER_SENTENCES.load);
      }
      this.loaded = { thread, dim: reply.dim };
      this.parts.log.info('voice.speaker.loaded', { loadMs: Math.round(reply.loadMs), dim: reply.dim });
      this.touch();
      return this.loaded;
    } catch (error) {
      if (error instanceof SpeakerUnavailable) throw error;
      await thread.terminate();
      // A host that stopped is tried again at the next use (until it keeps stopping); a load that failed is not, until a restart.
      if (!wasStopped(error)) this.failure = reasonOf(error);
      this.parts.log.warn('voice.speaker.load_error', { reason: reasonOf(error).slice(0, 400) });
      throw new SpeakerUnavailable(SPEAKER_SENTENCES.load);
    }
  }

  /** The host ended on its own: after too many in a row the extractor is given up until a restart. */
  private noteStopped(reason: string): void {
    this.parts.log.warn('voice.speaker.stopped', { reason });
    if (this.stops.note(reason)) {
      this.failure = `it stopped ${MAX_CONSECUTIVE_STOPS} times in a row; the last time ${reason}`;
      this.parts.log.warn('voice.speaker.given_up', { reason: this.failure });
    }
  }

  private async release(thread: SpeakerThread): Promise<void> {
    let cancel: (() => void) | undefined;
    const late = new Promise<void>(resolve => {
      cancel = this.parts.clock.after(RELEASE_WAIT, resolve);
    });
    await Promise.race([
      thread.call({ kind: 'release' }).then(
        () => undefined,
        () => undefined,
      ),
      late,
    ]);
    cancel?.();
  }

  /** Nothing used it just now: it leaves after `after` from here (`stay.ts`). */
  rest(after: Duration): void {
    if (this.loaded !== undefined) this.touch(after);
  }

  /** Hearing needs the room and no other stream is open: a call without the lock still hears, one without hearing is no call. */
  async giveWay(): Promise<boolean> {
    if (this.loaded === undefined) return false;
    this.parts.log.info('voice.speaker.gave_way');
    await this.unload('pick');
    return true;
  }

  private touch(after: Duration = this.parts.idle?.() ?? IDLE_UNLOAD): void {
    this.cancelIdle?.();
    this.cancelIdle = this.parts.clock.after(after, () => {
      this.cancelIdle = undefined;
      this.parts.log.info('voice.speaker.idle_unload');
      this.unload('idle').catch(() => undefined);
    });
  }
}
