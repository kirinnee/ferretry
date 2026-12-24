import { seconds, type Duration } from '@ferretry/std';
import type { Clock } from '@ferretry/kernel/contract';
import type { VoiceSpan } from '../../../contract/index.ts';
import { reasonOf } from '../native/install.ts';
import { MAX_CONSECUTIVE_STOPS, StopLedger, wasStopped } from '../native/stopped.ts';
import type { LetGo, SpeechThread } from './ports.ts';
import type { NativeLoadRole, PinnedFile } from './protocol.ts';

/** How long the thread is given to let go of what it holds before it is ended regardless. */
const RELEASE_WAIT = seconds(2);

/**
 * How long a pause check waits for the detector's answer. A channel that is alive but stuck (not crashed, not refusing) would
 * otherwise hold every pause check, and the turn would never end; past this the call counts as a strike and the engine's own thread answers.
 */
const DETECT_DEADLINE = seconds(1);

/** Detects refused in a row by a loaded thread before it is given up (the engine's own thread answers instead). */
const MAX_CALL_FAILURES = 3;

/** The two small files voice detection reads (Silero and the runtime it runs on), by role. */
export type DetectorFiles = Readonly<Record<NativeLoadRole, PinnedFile>>;

export interface DetectorEngineParts {
  readonly clock: Pick<Clock, 'after'>;
  /** Starts a speech thread of the voice host, so a fault in it ends that thread's host and not the daemon. */
  readonly start: () => SpeechThread;
  readonly log: {
    info(message: string, fields?: Readonly<Record<string, string | number | boolean | null | undefined>>): void;
    warn(message: string, fields?: Readonly<Record<string, string | number | boolean | null | undefined>>): void;
  };
}

/**
 * THE NATIVE ENGINE'S VOICE DETECTOR on a speech thread of its own (Silero, loaded alone: the worker's `vad` load, the one
 * Google's engine already uses). On the native engine Parakeet decodes on the speech thread, and a pause check that landed behind
 * an interim decode waited for it (about half a second on the real bench: `pauseLagMs`); here the check runs BESIDE the decodes.
 * It is the keyword spotter's shape (`keyword-engine.ts`): a thread of its own, loaded in the background at the first use, ended with the speech
 * engine (which calls {@link unload}), with its native handles let go first.
 *
 * NEVER WORSE THAN TODAY, and it never throws at a stream: a thread that will not start or load, a call it refuses or never answers, or a host that
 * keeps stopping makes {@link detect} answer `undefined`, and the speech engine detects on its own thread as it did before.
 */
export class DetectorEngine {
  private thread: SpeechThread | undefined;
  private loading: Promise<SpeechThread | undefined> | undefined;
  /** Bumped by every {@link unload}: a load that began before it is superseded and ends its own thread. */
  private generation = 0;
  /** Why this thread is not what detects, once this process saw it fail; forgotten at a restart. */
  private failure: string | undefined;
  private refused = 0;
  private readonly stops = new StopLedger();

  constructor(private readonly parts: DetectorEngineParts) {}

  /**
   * The spans this audio holds, found on the detector's own thread; `undefined` when the caller must detect itself. A check NEVER
   * waits for the detector to load: while it is not loaded (yet, or after its channel ended) the load starts in the background and
   * this answers `undefined`, so the engine's own thread, which is free, answers this check as it did before the detector existed.
   */
  async detect(samples: Float32Array, files: () => DetectorFiles): Promise<readonly VoiceSpan[] | undefined> {
    if (this.failure !== undefined) return undefined;
    const thread = this.thread;
    if (thread === undefined) {
      void this.warm(files);
      return undefined;
    }
    const generation = this.generation;
    const copy = samples.slice();
    try {
      const reply = await this.within(DETECT_DEADLINE, thread.call({ kind: 'detect', samples: copy }, [copy.buffer]));
      if (reply.kind !== 'detect') throw new Error('unexpected reply');
      this.refused = 0;
      this.stops.clear();
      return reply.spans;
    } catch (error) {
      // An unload that ended the thread under this call is the engine going idle, not the thread failing: it is no strike.
      if (generation !== this.generation) return undefined;
      this.parts.log.warn('voice.detector.call_failed', { reason: reasonOf(error).slice(0, 200) });
      this.refused += 1;
      if (this.refused >= MAX_CALL_FAILURES) this.giveUp(`it refused ${String(MAX_CALL_FAILURES)} calls in a row`);
      return undefined;
    }
  }

  /** `call`'s answer, or a refusal once `deadline` passes: a late answer is dropped, and a late refusal is not an unhandled one. */
  private async within<T>(deadline: Duration, call: Promise<T>): Promise<T> {
    call.catch(() => undefined);
    let cancel: (() => void) | undefined;
    const late = new Promise<never>((_, reject) => {
      cancel = this.parts.clock.after(deadline, () => reject(new Error('no answer within the deadline')));
    });
    try {
      return await Promise.race([call, late]);
    } finally {
      cancel?.();
    }
  }

  /** Loads the thread if it is not loaded (a no-op once it is, or once it was given up); resolves when the load has settled. */
  async warm(files: () => DetectorFiles): Promise<void> {
    if (this.failure !== undefined) return;
    await this.ensureLoaded(files);
  }

  /** Ends the thread now, freeing its memory; a later detect loads again. A load in flight is superseded and ends its own thread. */
  async unload(why?: LetGo): Promise<void> {
    this.generation += 1;
    const thread = this.thread;
    this.thread = undefined;
    this.loading = undefined;
    if (thread === undefined) return;
    await this.release(thread);
    await thread.terminate(why);
  }

  private giveUp(reason: string): void {
    this.failure = reason;
    this.parts.log.warn('voice.detector.given_up', { reason });
    const thread = this.thread;
    this.thread = undefined;
    this.loading = undefined;
    void thread?.terminate();
  }

  private async ensureLoaded(files: () => DetectorFiles): Promise<SpeechThread | undefined> {
    if (this.thread !== undefined) return this.thread;
    if (this.loading === undefined) {
      const generation = this.generation;
      this.loading = this.load(generation, files)
        .catch((error: unknown) => {
          this.parts.log.warn('voice.detector.load_error', { reason: reasonOf(error).slice(0, 400) });
          return undefined;
        })
        .finally(() => {
          if (this.generation === generation) this.loading = undefined;
        });
    }
    return await this.loading;
  }

  private async load(generation: number, files: () => DetectorFiles): Promise<SpeechThread | undefined> {
    const small = files();
    const thread = this.parts.start();
    thread.onEnd(stopped => {
      if (this.thread === thread) {
        this.thread = undefined;
        this.loading = undefined;
      }
      if (stopped === undefined) return;
      this.parts.log.warn('voice.detector.stopped', { reason: stopped });
      if (this.stops.note(stopped))
        this.giveUp(`it stopped ${String(MAX_CONSECUTIVE_STOPS)} times in a row; the last time ${stopped}`);
    });
    try {
      const reply = await thread.call({ kind: 'load', engine: 'vad', files: small });
      if (reply.kind !== 'load') throw new Error('unexpected reply');
      if (generation !== this.generation) {
        await thread.terminate();
        return undefined;
      }
      this.thread = thread;
      this.parts.log.info('voice.detector.loaded', { loadMs: Math.round(reply.loadMs) });
      return thread;
    } catch (error) {
      await thread.terminate();
      // A host that stopped is tried again at the next use (until it keeps stopping); a load that failed is not, until a restart.
      if (!wasStopped(error)) this.failure = reasonOf(error);
      throw error;
    }
  }

  private async release(thread: SpeechThread): Promise<void> {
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
}
