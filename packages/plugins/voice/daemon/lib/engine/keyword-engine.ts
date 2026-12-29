import type { Clock } from '@ferretry/kernel/contract';
import { type Duration, minutes, seconds } from '@ferretry/std';
import { VoiceEngineError, type VoiceStopWords } from '../../../contract/index.ts';
import type { KeywordHit, KeywordPort } from '../stream/keyword-spotter.ts';
import { NATIVE_ADDON_ROLE, type NativeParts } from '../native/catalog.ts';
import { reasonOf } from '../native/install.ts';
import { MAX_CONSECUTIVE_STOPS, StopLedger, wasStopped } from '../native/stopped.ts';
import { KWS_FILES, type EngineFile } from './catalog.ts';
import { IDLE_UNLOAD } from './stay.ts';
import { installFiles, SourceMovedError } from './installer.ts';
import type { EnginePathsPort, HttpPort, KeywordThread, LetGo } from './ports.ts';

/** How long a model that would not download is left alone before the next use tries again. */
const FETCH_RETRY = minutes(10);

/** What the page says of a download that did not end. */
const whyOf = (error: unknown): VoiceStopWords['state'] =>
  error instanceof SourceMovedError
    ? 'moved'
    : error instanceof VoiceEngineError && error.code === 'no_disk'
      ? 'no_disk'
      : 'failed';

/** How long the thread is given to let go of its native handles before it is ended regardless. */
const RELEASE_WAIT = seconds(8);

/**
 * The most audio a stream may have waiting at the spotter (units of 40 ms): a host that falls behind must not queue a reply's
 * worth of sound, and a hit that is seconds late is no hit. Audio past it is not sent; the stretch is simply not heard.
 */
const MAX_BACKLOG = 25;

/** A stream whose audio the spotter refuses this many times in a row hears no more through it. */
const MAX_FEED_FAILURES = 3;

export interface KeywordEngineParts {
  readonly http: HttpPort;
  readonly clock: Pick<Clock, 'after'>;
  /** How long it stays in memory after a use, asked at each one (`stay.ts`). Absent: {@link IDLE_UNLOAD}. */
  readonly idle?: () => Duration;
  /** The speech engine's folder: the native library (addon and its two shared libraries) is read from there. Nothing is written to it. */
  readonly engineFiles: EnginePathsPort;
  /** This feature's own folder: the keyword model. */
  readonly files: EnginePathsPort;
  /** This machine's pinned native library. Absent, or without a target: no spotter here. */
  readonly native?: NativeParts;
  /** Starts a speech thread of the voice host, so a fault in the native library ends the host and not the daemon. */
  readonly start: () => KeywordThread;
  /** The keyword lines every stream is given (`keyword-spotter.ts` owns them). */
  readonly keywords: string;
  /** Whether the person's setting has the spotter on: with it off the model is never fetched (the setting is read at each call). */
  readonly enabled: () => boolean;
  /** Absent: the real files (a suite names tiny ones). */
  readonly model?: readonly EngineFile[];
  readonly log: {
    info(message: string, fields?: Readonly<Record<string, string | number | boolean | null | undefined>>): void;
    warn(message: string, fields?: Readonly<Record<string, string | number | boolean | null | undefined>>): void;
  };
}

interface Loaded {
  readonly thread: KeywordThread;
}

/**
 * THE MACHINE'S KEYWORD SPOTTER (`../stream/keyword-spotter.ts`): the k2-fsa keyword zipformer on the native sherpa-onnx library, in a
 * speech thread of the voice host of its own, so the spotting runs BESIDE Parakeet and never on the daemon's event loop. It is
 * the speaker embedder's shape: its model files sit in a folder of their own and are fetched in the background after a speech
 * Install (and at the first use otherwise), it proves them against their pins at every load, loads on the first use, ends when the
 * speech engine does and lets go of its native handles first.
 *
 * It NEVER throws at a stream: with no native library, a file missing or refused, or a thread that will not start, {@link open}
 * answers `undefined` and the stream runs on today's path alone.
 */
export class KeywordEngine {
  private loaded: Loaded | undefined;
  private loading: Promise<Loaded | undefined> | undefined;
  private fetching: Promise<void> | undefined;
  /** Set after a failed download, cleared by the clock: no retry storm. */
  private fetchHold = false;
  private cancelHold: (() => void) | undefined;
  /** Why the last download did not end (forgotten when the next one begins). */
  private fetchFailed: VoiceStopWords['state'] | undefined;
  private cancelIdle: (() => void) | undefined;
  /** Bumped by every {@link unload}: a load that began before it is superseded and ends its own thread. */
  private generation = 0;
  /** Why the spotter is not what runs, once this process saw it fail; forgotten at a restart. */
  private failure: string | undefined;
  private readonly stops = new StopLedger();
  private streams = 0;
  /** Streams that listen through it, or are about to. */
  private users = 0;

  constructor(private readonly parts: KeywordEngineParts) {}

  /** A port for one stream's audio, or `undefined` when this machine has no spotter ready (a download still running counts as not ready). */
  async open(): Promise<KeywordPort | undefined> {
    this.users += 1;
    const loaded = await this.ensureLoaded();
    if (loaded === undefined) {
      this.users -= 1;
      return undefined;
    }
    this.touch();
    this.streams += 1;
    return new ThreadPort(this, this.streams, loaded, this.parts.log);
  }

  /** Starts fetching the model in the background when the native engine is here and the model is not (never waits, never throws). */
  prefetch(): void {
    if (this.parts.enabled()) void this.fetchModel();
  }

  /**
   * How the model stands when it is NOT here although this machine would use it: what Settings says, so that a machine without its stop
   * words is never silent about it. `undefined`: it is here, the person switched it off, or there is no native engine to run it.
   */
  async lacking(): Promise<VoiceStopWords | undefined> {
    if (!this.parts.enabled() || !(await this.nativeInstalled()) || (await this.present())) return undefined;
    return {
      state: this.fetching !== undefined ? 'downloading' : (this.fetchFailed ?? 'missing'),
      sizeBytes: this.files.reduce((sum, file) => sum + file.bytes, 0),
    };
  }

  /** The person's Try again: a download now, whatever the last one did (never waits, never throws). */
  fetchAgain(): void {
    this.endHold();
    this.prefetch();
  }

  /** One line at the daemon's start: whether the stop words are here, and if not why. Never throws and never fetches. */
  async report(): Promise<void> {
    try {
      const lacking = await this.lacking();
      const state =
        lacking?.state ?? (!this.parts.enabled() ? 'off' : (await this.present()) ? 'here' : 'no_native_engine');
      this.parts.log.info('voice.keywords.status', { state });
    } catch {
      this.parts.log.info('voice.keywords.status', { state: 'unreadable' });
    }
  }

  private endHold(): void {
    this.cancelHold?.();
    this.cancelHold = undefined;
    this.fetchHold = false;
  }

  /** Resolves when the running download has ended (a test waits on it). */
  async settled(): Promise<void> {
    await this.fetching;
  }

  /** Ends the thread now, freeing its memory; a later open loads again. A load in flight is superseded and ends its own thread. */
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

  /**
   * The speech engine left memory: this leaves too, unless a stream still listens through it. On its own it would keep the voice host, and with
   * it what the other models left behind, so that the next call finds no room on a small computer.
   */
  async leaveWithHearing(why?: LetGo): Promise<void> {
    if (this.users === 0) await this.unload(why);
  }

  /** @internal A stream has closed its port. */
  left(): void {
    this.users -= 1;
  }

  private get files(): readonly EngineFile[] {
    return this.parts.model ?? KWS_FILES;
  }

  private get target(): NonNullable<NativeParts['target']> | undefined {
    return this.parts.native?.target;
  }

  private async present(): Promise<boolean> {
    for (const file of this.files) if ((await this.parts.files.size(file)) !== file.bytes) return false;
    return true;
  }

  /** Whether the native library's files are on disk whole (the speech engine's Install put them there). */
  private async nativeInstalled(): Promise<boolean> {
    const target = this.target;
    if (target === undefined) return false;
    for (const file of target.files) if ((await this.parts.engineFiles.size(file)) !== file.bytes) return false;
    return true;
  }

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
      if (!(await this.nativeInstalled()) || (await this.present())) return;
      this.fetchFailed = undefined;
      this.parts.log.info('voice.keywords.fetch', { bytes: this.files.reduce((sum, file) => sum + file.bytes, 0) });
      await installFiles(this.parts.http, this.parts.files, () => undefined, this.files);
    } catch (error) {
      this.fetchFailed = whyOf(error);
      this.fetchHold = true;
      this.cancelHold = this.parts.clock.after(FETCH_RETRY, () => this.endHold());
      this.parts.log.warn('voice.keywords.fetch_failed', { reason: reasonOf(error) });
    }
  }

  private async ensureLoaded(): Promise<Loaded | undefined> {
    if (this.loaded !== undefined) return this.loaded;
    if (this.loading === undefined) {
      const generation = this.generation;
      this.loading = this.load(generation)
        .catch((error: unknown) => {
          this.parts.log.warn('voice.keywords.load_error', { reason: reasonOf(error).slice(0, 400) });
          return undefined;
        })
        .finally(() => {
          if (this.generation === generation) this.loading = undefined;
        });
    }
    return await this.loading;
  }

  private async load(generation: number): Promise<Loaded | undefined> {
    const { engineFiles, files } = this.parts;
    const target = this.target;
    if (target === undefined || this.failure !== undefined) return undefined;
    if (!(await this.nativeInstalled())) return undefined;
    if (!(await this.present())) {
      // Not on disk (a machine that installed speech before the model existed, or an Install still fetching): fetch it, run without.
      void this.fetchModel();
      return undefined;
    }
    // Every load proves the library AND the model against their pins (by the remembered proof when the file is exactly the one
    // proved), because the folders are ones other programs of this user can write. The speech engine's files are never deleted
    // from here: that engine says and fixes its own.
    if ((await engineFiles.verify(target.files)).length > 0) return undefined;
    const bad = await files.verify(this.files);
    if (bad.length > 0) {
      for (const file of bad) await files.remove(file);
      this.parts.log.warn('voice.keywords.refused', {});
      return undefined;
    }
    const addon = target.files.find(file => file.role === NATIVE_ADDON_ROLE);
    if (addon === undefined || generation !== this.generation) return undefined;
    const path = (role: string): string => {
      const file = this.files.find(entry => entry.role === role);
      if (file === undefined) throw new Error(`the keyword model has no ${role}`);
      return files.pathOf(file);
    };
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
        kind: 'kws-load',
        addon: engineFiles.pathOf(addon),
        keywords: this.parts.keywords,
        paths: {
          encoder: path('kws-encoder'),
          decoder: path('kws-decoder'),
          joiner: path('kws-joiner'),
          tokens: path('kws-tokens'),
          keywords: path('kws-keywords'),
        },
      });
      if (reply.kind !== 'kws-load') throw new Error('unexpected reply');
      if (generation !== this.generation) {
        await this.release(thread);
        await thread.terminate();
        return undefined;
      }
      this.loaded = { thread };
      this.parts.log.info('voice.keywords.loaded', { loadMs: Math.round(reply.loadMs) });
      this.touch();
      return this.loaded;
    } catch (error) {
      await thread.terminate();
      // A host that stopped is tried again at the next use (until it keeps stopping); a load that failed is not, until a restart.
      if (!wasStopped(error)) this.failure = reasonOf(error);
      throw error;
    }
  }

  /** The host ended on its own: after too many in a row the spotter is given up until a restart. */
  private noteStopped(reason: string): void {
    this.parts.log.warn('voice.keywords.stopped', { reason });
    if (this.stops.note(reason)) {
      this.failure = `it stopped ${MAX_CONSECUTIVE_STOPS} times in a row; the last time ${reason}`;
      this.parts.log.warn('voice.keywords.given_up', { reason: this.failure });
    }
  }

  private async release(thread: KeywordThread): Promise<void> {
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

  /** @internal Each audio call keeps the spotter loaded. */
  touch(after: Duration = this.parts.idle?.() ?? IDLE_UNLOAD): void {
    this.cancelIdle?.();
    this.cancelIdle = this.parts.clock.after(after, () => {
      this.cancelIdle = undefined;
      this.parts.log.info('voice.keywords.idle_unload');
      void this.unload('idle');
    });
  }

  /** @internal An answered call clears the stops-in-a-row count. */
  answered(): void {
    this.stops.clear();
  }
}

/** One stream's audio on the spotter's thread. Every call is answered; a thread that is gone answers "nothing heard". */
class ThreadPort implements KeywordPort {
  private waiting = 0;
  private closed = false;
  /** Feeds the thread refused in a row: after {@link MAX_FEED_FAILURES} this stream's spotter is given up. */
  private refused = 0;
  /** Set when {@link refused} reached the limit: final, whatever a feed already queued answers after it. */
  private gaveUp = false;

  constructor(
    private readonly engine: KeywordEngine,
    private readonly key: number,
    private readonly loaded: Loaded,
    private readonly log: KeywordEngineParts['log'],
  ) {}

  async feed(samples: Float32Array): Promise<KeywordHit | undefined> {
    if (this.closed || this.gaveUp || this.waiting >= MAX_BACKLOG) return undefined;
    this.waiting += 1;
    const copy = samples.slice();
    try {
      const reply = await this.loaded.thread.call({ kind: 'kws-feed', key: this.key, samples: copy }, [copy.buffer]);
      if (reply.kind !== 'kws-feed' || this.gaveUp) return undefined;
      this.refused = 0;
      this.engine.answered();
      this.engine.touch();
      return reply.hit;
    } catch (error) {
      // Said once per failure and never retried forever: a feed the thread keeps refusing ends this stream's spotter.
      this.refused += 1;
      this.log.warn('voice.keywords.feed_failed', { key: this.key, reason: reasonOf(error).slice(0, 200) });
      if (this.refused >= MAX_FEED_FAILURES && !this.gaveUp) {
        this.gaveUp = true;
        this.log.warn('voice.keywords.feed_given_up', { key: this.key });
      }
      return undefined;
    } finally {
      this.waiting -= 1;
    }
  }

  async reset(): Promise<void> {
    if (this.closed) return;
    await this.loaded.thread.call({ kind: 'kws-reset', key: this.key }).then(
      () => undefined,
      () => undefined,
    );
  }

  close(): void {
    if (this.closed) return;
    void this.reset();
    this.closed = true;
    this.engine.left();
  }
}
