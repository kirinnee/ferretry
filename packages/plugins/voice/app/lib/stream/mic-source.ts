import {
  type LinkClass,
  PRE_ROLL_UNITS,
  type SampleCut,
  STREAM_SAMPLE_RATE,
  UNIT_MS,
  UNIT_SAMPLES,
} from '../../../contract/index.ts';
import { trustedWorkerUrl } from '../../shell-voice.ts';
import { echoReference, type MicEcho } from './echo-reference.ts';
import { reopenVoiceOutput } from './media-output.ts';
import { createPacketEncoder, type PacketEncoder } from './opus-encoder.ts';
import type { MicSource, MicState, MicUnit } from './voice-stream.ts';

/** Opens the Opus encoder of a class: WebCodecs or the worker (`opus-encoder.ts`); a suite gives its own. */
export type OpenEncoder = (linkClass: LinkClass) => Promise<PacketEncoder>;

/** What the browser gives, narrowed to what this file touches so a suite can stand one in. */
export interface MicEnvironment {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  createContext(sampleRate: number): AudioContext;
  /** What the browser says about the microphone's permission; `undefined` where it does not say. */
  permission?(): Promise<PermissionState | undefined>;
  /** Is the page showing? */
  visible(): boolean;
  /** Told whenever the page turns visible or hidden. Returns the call that stops listening. */
  onVisibility(listener: () => void): () => void;
  /** Milliseconds, monotonic. */
  now(): number;
  /** Runs `run` every `ms` until the returned call is made. */
  repeat(run: () => void, ms: number): () => void;
  /**
   * The worklet reader's module address, through the `fy-worker` policy; `undefined` when this build has none. Absent on an
   * environment that has no worklet at all (a suite's stand-in): it reads with a ScriptProcessor.
   */
  workletUrl?(): Promise<string | undefined>;
  /** Makes the worklet reader's node on `context`, once its module is loaded. */
  workletNode?(context: AudioContext): MicWorkletNode;
  /** Is this browser's engine Chromium (Chrome, Edge, Android), not a WebKit one (Safari, every browser on an iPhone) nor Firefox? */
  chromium?(): boolean;
  /** The one-browser switch (`localStorage['fy-voice-reader']`): `script`, `worklet` or nothing. */
  readerSwitch?(): string | undefined;
  /** One line to the page's log (which reader this call uses, and why). */
  log?(line: string): void;
  /** Why this environment has no worklet reader, for the log line (an environment that is not voice mode's). */
  noWorkletWhy?: string;
}

/** One block of the microphone as the worklet posts it: 2048 samples, and the audio time at which the block ENDED. */
interface MicWorkletBlock {
  readonly samples: Float32Array;
  readonly end: number;
}

/** The worklet node as this file uses it: a node that posts blocks. */
export interface MicWorkletNode extends AudioNode {
  readonly port: {
    onmessage: ((event: { readonly data: MicWorkletBlock }) => void) | null;
    /** Tells the worklet how many blocks the page has taken (`{ taken }`): what lets it post more. */
    postMessage(message: unknown): void;
  };
}

/**
 * WHICH READER (the one constant that undoes the worklet): `'worklet'` reads the microphone off the page's main thread
 * (`worker/mic-worklet.ts`), `'script'` is the ScriptProcessor this file always had. Set to `'script'`, the app is as before. One
 * browser can be switched without a new version: `localStorage['fy-voice-reader'] = 'script' | 'worklet'`.
 */
const MIC_READER: 'worklet' | 'script' = 'worklet';

/** The block length both readers use (samples): `echo-reference.ts` counts back two of them from a block's playback time. */
const BLOCK = 2048;
/** A block that arrives later than this after it was captured is a LATE block: nothing said of when it was heard is believed. */
const LATE_S = 0.1;
/** A block older than this is dropped and handled like a pause (the daemon closes a silent stream after 5 s anyway). */
const STALE_S = 5;
/** No block this long after the start, while the audio context runs: the worklet is given up for today's reader. */
const FIRST_BLOCK_MS = 1_000;
/**
 * What is blanked after an Unmute or a reopen, on top of everything captured before it: a block that BEGAN less than this after the
 * call is zeros. The context's clock the call reads can be a render quantum (about 3 ms) behind the real moment, so the margin is
 * several of them; the first block after an Unmute is blank by this rule exactly as it always was.
 */
const AFTER_MS = 20;

/** The worklet's module may take this long to load; then today's reader reads, and a module that comes later is ignored. */
const WORKLET_LOAD_MS = 2_000;
/**
 * THE LIMIT FOR UNITS WAITING TO BE ENCODED (a held encoder, a slow phone): when more than this many wait, the OLDEST are dropped and only
 * the newest {@link KEEP_PENDING_UNITS} stay; order holds, and nothing dropped is sent late. 125 units are 5 s, the same age as a stale block.
 */
const MAX_PENDING_UNITS = 125;
const KEEP_PENDING_UNITS = 25;
/** What a barge-in sends from before its release: the kept units, and any block of this long that is still on its way. */
const PRE_ROLL_S = (PRE_ROLL_UNITS * UNIT_MS) / 1_000;

/** Two audio times closer than this (seconds) are the same instant: a block that begins where a span ended is not in it. */
const TIME_EPS = 1e-6;

/** Where the build put the worklet's script; the page's entry (`app/index.ts`) gives a loader for `mic-worklet-assets.ts`. */
let workletUrlLoader: (() => Promise<string>) | undefined;
/** Where the page writes the one line that names the reader (the page's entry gives its console: this folder writes to none). */
let readerLog: ((line: string) => void) | undefined;
export const provideMicWorklet = (load: (() => Promise<string>) | undefined, log?: (line: string) => void): void => {
  workletUrlLoader = load;
  readerLog = log;
};

/** A hidden page whose microphone has delivered no samples for this long is paused (V-11). */
const STALL_MS = 1_500;
/** How often a hidden page is checked for that. */
const STALL_CHECK_MS = 500;

const CAPTURE: MediaStreamConstraints = {
  audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
};

/** Why a reopen did not work, in a sentence for the person. */
function reopenFailure(cause: unknown): string {
  return cause instanceof Error && cause.name === 'NotAllowedError'
    ? 'The microphone is blocked. Allow it for this site, then tap Resume.'
    : 'The microphone could not be reopened. Tap Resume to try again.';
}

const ignore = (): void => undefined;

/**
 * Linear resampling of one block, with the fractional position carried across blocks so no sample is repeated or lost.
 * A browser that honours `sampleRate: 16000` never needs it; Safari may not.
 */
export function resampler(from: number, to: number): (block: Float32Array) => Float32Array {
  if (from === to) return block => block;
  const step = from / to;
  // Where the next output sample sits, in input samples from the start of the block (negative: between the last block's end and this one's start).
  let position = 0;
  let previous = 0;
  return block => {
    const sample = (index: number): number => (index < 0 ? previous : (block[index] ?? 0));
    const out: number[] = [];
    while (Math.floor(position) + 1 < block.length) {
      const base = Math.floor(position);
      const a = sample(base);
      out.push(a + (sample(base + 1) - a) * (position - base));
      position += step;
    }
    position -= block.length;
    previous = block[block.length - 1] ?? previous;
    return Float32Array.from(out);
  };
}

/**
 * The real microphone: the browser's echo cancellation on (voice mode keeps the mic open while the machine speaks), and where it is
 * given `echo` (voice mode only, {@link voiceModeMic}) the page's own on top of it (`echo-reference.ts`: each unmuted block less
 * the reply the page was playing, BEFORE the units are made, so the encoder and barge-in both get the cancelled sound and each unit
 * says how much echo may be left in it; nothing held by it crosses a mute, a reopen or a stream's start or end), 16 kHz mono, in
 * 640-sample units, each encoded to its constant-size Opus packet here, before it goes anywhere (the stream only frames it).
 *
 * TWO READERS, one use of a block ({@link MIC_READER}). A ScriptProcessor runs on the page's main thread and holds two blocks of
 * 128 ms: a page held longer than about 130 ms has sound written over before it is read (a sentence is then sent with wrong words and
 * logged as `sent`). The AudioWorklet (`worker/mic-worklet.ts`, Chrome and Edge only) copies the microphone off the main thread in the
 * same 2048-sample blocks and posts each with the audio time at which it ended, so a block that arrives late is still whole, and is
 * judged by when it was CAPTURED: sound captured while muted, or while the page's own voice spoke (local only), never leaves the
 * page however late it arrives; a late block is never said to be "heard" (the reply's echo is a thing of the moment). Today's reader
 * stays: it is used for the rest of a call when there is no worklet, loading it fails, or no block comes in the first second.
 */
export function browserMic(
  environmentGiven?: MicEnvironment,
  openEncoder: OpenEncoder = linkClass => createPacketEncoder(linkClass),
  echo?: MicEcho,
  /** Told the moment the capture is granted (the microphone is open), before the encoder is made; a promise it returns is awaited before any sound is captured. */
  live: () => void | Promise<void> = ignore,
  /** Voice mode's own microphone: the page's environment may read with a worklet. The talk test and dictation read as they always did. */
  voice = false,
): MicSource & { resume(): Promise<void> } {
  const environment = environmentGiven ?? browserEnvironment(voice);
  let encoder: PacketEncoder | undefined;
  let stream: MediaStream | undefined;
  /** A capture the browser granted that nothing runs on yet: `start` takes it, `stop` lets it go (a start that failed included). */
  let granted: MediaStream | undefined;
  const letGo = (): void => {
    for (const track of granted?.getTracks() ?? []) track.stop();
    granted = undefined;
  };
  /** Asks for the capture (once: what was granted and not used yet is the answer). `false`: stopped meanwhile, and it is let go. */
  const claim = async (): Promise<boolean> => {
    const wanted = generation;
    // A kept capture whose device has gone meanwhile (a headset pulled out) would be silence: ask again.
    if (granted?.getTracks().some(track => track.readyState === 'ended')) letGo();
    const answer = granted ?? (await environment.getUserMedia(CAPTURE));
    if (wanted === generation) {
      granted = answer;
      return true;
    }
    // Stopped while the browser was still asking: the capture it now hands over is released before anything is built on it.
    for (const track of answer.getTracks()) track.stop();
    return false;
  };
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  /** What the capture is wired into: the worklet's node, or the ScriptProcessor. */
  let node: AudioNode | undefined;
  /** Audio time before which a block holds sound that may have been captured while muted (or away): it is zeros however late it comes. */
  let silenceUntil = 0;
  /** The audio times at which the microphone was local only (`to` is infinite while it is). A block captured in one is never sent live. */
  let localSpans: { from: number; to: number; released?: true }[] = [];
  /** The local span before the last block ended by a RELEASE (a barge-in), not by the page's voice ending on its own. */
  let localReleased = false;
  /** The sound waiting in the queue, or held by the resampler, was heard while local only: the next unit that holds any of it is local too. */
  let tainted = false;
  /** The capture context's own clock, which a worklet block's time is on. */
  const audioNow = (): number => context?.currentTime ?? 0;
  /** The audio time a `release` was asked at: the page's own voice was over then, however long the queued release takes to run. */
  let releaseAt = 0;
  const setLocal = (value: boolean, at = audioNow()): void => {
    if (value === localOnly) return;
    localOnly = value;
    if (value) {
      localReleased = false;
      localSpans.push({ from: at, to: Number.POSITIVE_INFINITY });
    } else {
      const last = localSpans.at(-1);
      if (last !== undefined) last.to = at;
      localSpans = localSpans.filter(span => span.to > audioNow() - STALE_S - 1);
    }
  };
  /** A block dropped as too old is a pause until a fresh one comes. */
  let stalePaused = false;
  let scriptNode: ScriptProcessorNode | undefined;
  let workletNode: MicWorkletNode | undefined;
  /** Set by `start`: leaves the worklet for today's reader, with the reason for the log. */
  let fallbackToScript: (why: string) => void = ignore;
  /**
   * PAUSED, NOT ENDED (V-11). The system took the capture (the track went `mute` or `ended`), or the page is hidden and no sample
   * has come for `STALL_MS`. Nothing here ends: the stream stays open, the person (the panel) mutes it so what is sent is what a
   * mute sends, and the capture is reopened by itself when the page is visible (or by `resume`).
   */
  let paused = false;
  let report: (state: MicState) => void = ignore;
  let lastBlockAt = 0;
  let unwatch: (() => void)[] = [];
  let reopening: Promise<void> | undefined;
  /** Bumped by every `stop`: a permission prompt answered after it belongs to a microphone nobody wants any more. */
  let generation = 0;
  let rate = STREAM_SAMPLE_RATE;
  let resample = resampler(rate, STREAM_SAMPLE_RATE);
  let queue = new Float32Array(0);
  /** The echo expected in what `queue` holds of the block it came from. */
  let queueEcho = 0;
  /** The microphone BEFORE the canceller, from the same sample `queue` starts at (it runs ahead by what the canceller holds). */
  let rawQueue = new Float32Array(0);
  /** Muted time is zero samples, made HERE where the audio is captured, before any of it is buffered or resampled. */
  let muted = false;
  /** The first block after Unmute may hold audio captured while muted (a block is up to 128 ms old), so it is sent as zeros. */
  let straddles = false;
  /**
   * LOCAL ONLY (V3): the phone's own voice is speaking, so what the microphone hears may be that voice. Real samples go to the
   * page's own detector (`MicUnit.local`); what goes upstream is silence, and the last {@link PRE_ROLL_UNITS} real units are
   * kept here (encoded, in memory only) for `release` to send in order before live audio.
   */
  let localOnly = false;
  /** A `release` is queued: a `setLocalOnly` meanwhile waits for it, so the kept units are never dropped by it. */
  let releasing = false;
  let afterRelease = false;
  let kept: MicUnit[] = [];
  /**
   * Asked once per captured block, before it is buffered or encoded: is the page's reply heard now? Its answer is the `heard` stamp of
   * every unit that block completes (review 3361 fix2, 2). Units only leave after their encode, which can fall far behind the capture.
   */
  let heardNow: () => boolean = () => false;
  /** Asked at the same moment: where the reply's sound is (its `place`, carried through the encode like `heard`). */
  let placeNow: () => SampleCut | undefined = () => undefined;
  /** Queues the release behind every unit already being encoded; set by `start`. */
  let queueRelease: () => void = ignore;
  /** Pending samples and resampler state belong to one side of a mute edge: neither crosses it. */
  const reset = (): void => {
    queue = new Float32Array(0);
    queueEcho = 0;
    rawQueue = new Float32Array(0);
    tainted = false;
    resample = resampler(rate, STREAM_SAMPLE_RATE);
    echo?.drop();
  };
  const pause = (): void => {
    if (paused) return;
    paused = true;
    report({ paused: true });
  };
  const back = (): void => {
    if (!paused) return;
    paused = false;
    lastBlockAt = environment.now();
    // The first block after a reopen may hold what was captured while away: it goes as zeros, like the first one after Unmute.
    straddles = true;
    silenceUntil = Math.max(silenceUntil, audioNow() + AFTER_MS / 1_000);
    report({ paused: false });
  };
  /** Listens to the capture's own pauses; returns the call that stops. */
  const watchTracks = (captured: MediaStream, reopen: () => Promise<void>): (() => void) => {
    const offs = captured.getTracks().flatMap(track => {
      const on = (type: 'mute' | 'unmute' | 'ended', run: () => void): (() => void) => {
        track.addEventListener(type, run);
        return () => track.removeEventListener(type, run);
      };
      return [
        on('mute', () => {
          stalePaused = false;
          pause();
        }),
        on('unmute', () => {
          if (paused && environment.visible() && track.readyState === 'live') back();
        }),
        on('ended', () => {
          stalePaused = false;
          pause();
          if (environment.visible()) void reopen();
        }),
      ];
    });
    return () => {
      for (const off of offs) off();
    };
  };
  const open = async (): Promise<void> => {
    const wanted = generation;
    if (stream === undefined || context === undefined || node === undefined) return;
    let granted: MediaStream;
    try {
      granted = await environment.getUserMedia(CAPTURE);
    } catch (cause) {
      if (wanted !== generation) return;
      paused = true;
      report({ paused: true, failure: reopenFailure(cause) });
      return;
    }
    if (wanted !== generation || context === undefined || node === undefined) {
      for (const track of granted.getTracks()) track.stop();
      return;
    }
    unwatch[0]?.();
    for (const track of stream?.getTracks() ?? []) track.stop();
    source?.disconnect();
    stream = granted;
    source = context.createMediaStreamSource(granted);
    source.connect(node);
    unwatch[0] = watchTracks(granted, reopen);
    void context.resume().catch(ignore);
    reset();
    back();
  };
  /** One reopen at a time: a second ask joins the one in flight. */
  const reopen = (): Promise<void> => {
    reopening ??= open().finally(() => {
      reopening = undefined;
    });
    return reopening;
  };
  return {
    resume: reopen,
    markHeard(probe) {
      heardNow = probe;
    },
    markPlace(probe) {
      placeNow = probe;
    },
    setLocalOnly(next) {
      if (releasing) afterRelease = next;
      else {
        setLocal(next);
        // Leaving local-only without a release (the voice ended on its own): what was kept is never sent.
        if (!next) kept = [];
      }
    },
    release() {
      // Nothing is kept unless the microphone is local only, and one release at a time.
      if (releasing || !localOnly) return;
      releasing = true;
      afterRelease = false;
      // The page's own voice is over as of this moment: a block that begins now or later is not local, whenever the queued release runs.
      releaseAt = audioNow();
      const open = localSpans.at(-1);
      if (open !== undefined && open.to === Number.POSITIVE_INFINITY) {
        open.to = releaseAt;
        // What was captured in the last PRE_ROLL before this moment is the barge-in: a block of it that comes late is live, in order.
        open.released = true;
      }
      localReleased = true;
      queueRelease();
    },
    setMuted(next) {
      if (next === muted) return;
      muted = next;
      // Nothing captured before a mute leaves the device, the kept units included.
      kept = [];
      straddles = !next;
      // A worklet block that comes late holds sound captured while muted (or before the mute, and not yet read): zeros, whenever it
      // arrives. Everything that began before this audio time, and one block after it, is blanked.
      if (!next) silenceUntil = Math.max(silenceUntil, audioNow() + AFTER_MS / 1_000);
      reset();
    },
    async ask() {
      const wanted = generation;
      if ((await environment.permission?.()) === 'granted' || wanted !== generation) return;
      await claim();
    },
    async start(onUnit, linkClass, onFailed, onState) {
      const wanted = generation;
      if (!(await claim())) return;
      // Where the reply route is being chosen the start waits for it: nothing is captured, so no turn is sent, before it settles.
      const routing = live();
      if (routing !== undefined) {
        await routing;
        if (wanted !== generation) return;
      }
      const opened = await openEncoder(linkClass);
      if (wanted !== generation) {
        opened.close();
        return;
      }
      encoder = opened;
      // Silence encoded once: a muted unit is this, so no muted sample is ever encoded, and a unit that was captured before a mute
      // but finishes encoding after it is swapped for it (nothing the person said after pressing Mute leaves the device).
      let silence: Uint8Array;
      try {
        silence = await opened.encode(new Int16Array(UNIT_SAMPLES));
      } catch (cause) {
        // A stop closes the encoder, and a call it was making fails with it: that is the person leaving, not a failure.
        if (wanted === generation) throw cause;
        return;
      }
      if (wanted !== generation || granted === undefined) {
        opened.close();
        return;
      }
      /** Units go out in the order they were captured, each after its own encode. */
      let encoding: Promise<void> = Promise.resolve();
      /** Units made and not yet gone, and the oldest still worth sending: a unit before `dropBelow` is dropped when its turn comes. */
      let made = 0;
      let pending = 0;
      let dropBelow = 0;
      const emit = (
        samples: Int16Array,
        mutedAtCapture: boolean,
        localAtCapture: boolean,
        heard: boolean,
        place: SampleCut | undefined,
        echo: number,
        raw: Int16Array | undefined,
      ): void => {
        made += 1;
        pending += 1;
        const mine = made;
        // THE RULE: more than MAX_PENDING_UNITS waiting means the encoder (or the page) is far behind. The oldest are dropped, the newest
        // KEEP_PENDING_UNITS stay, the order holds, and nothing dropped is sent late.
        if (pending > MAX_PENDING_UNITS) dropBelow = mine - KEEP_PENDING_UNITS + 1;
        encoding = encoding
          .then(async () => {
            if (wanted !== generation || mine < dropBelow) return;
            const packet = mutedAtCapture ? silence : await opened.encode(samples);
            if (wanted !== generation || mine < dropBelow) return;
            // `heard` is what it was at CAPTURE, carried through the encode (and the keep below), never read again here.
            const stamp = place === undefined ? {} : { place };
            if (muted)
              onUnit({ samples: new Int16Array(UNIT_SAMPLES), packet: silence, silent: true, heard, ...stamp });
            else if (localOnly || localAtCapture) {
              // The page hears the real sound; the machine is sent silence, and the real unit is kept for a barge-in.
              if (!mutedAtCapture && localOnly) {
                kept.push({ samples, packet, heard, echo, ...stamp, ...(raw === undefined ? {} : { raw }) });
                if (kept.length > PRE_ROLL_UNITS) kept.shift();
              }
              const kind = mutedAtCapture ? { silent: true as const } : {};
              onUnit({
                samples: new Int16Array(UNIT_SAMPLES),
                packet: silence,
                local: samples,
                heard,
                echo,
                ...stamp,
                ...kind,
              });
            } else if (mutedAtCapture) onUnit({ samples, packet, silent: true, heard, echo, ...stamp });
            else onUnit({ samples, packet, heard, echo, ...stamp, ...(raw === undefined ? {} : { raw }) });
          })
          .catch((cause: unknown) => {
            if (wanted === generation) onFailed(cause);
          })
          .finally(() => {
            pending -= 1;
          });
      };
      queueRelease = () => {
        encoding = encoding.then(() => {
          const burst = kept;
          kept = [];
          localOnly = afterRelease;
          if (afterRelease) localSpans.push({ from: releaseAt, to: Number.POSITIVE_INFINITY }); // asked for again while the release was queued
          releasing = false;
          if (wanted !== generation || muted) return;
          // The kept sound goes first, in the order it was heard; live audio follows it.
          for (const unit of burst) onUnit({ ...unit, preRoll: true });
        });
      };
      stream = granted;
      granted = undefined;
      const captureContext = environment.createContext(STREAM_SAMPLE_RATE);
      context = captureContext;
      source = captureContext.createMediaStreamSource(stream);
      rate = captureContext.sampleRate;
      reset();
      silenceUntil = 0;
      localSpans = localOnly ? [{ from: 0, to: Number.POSITIVE_INFINITY }] : [];
      /**
       * ONE USE OF A BLOCK, for both readers. `playbackTime` is the audio time the echo canceller places the block by; the flags are what
       * the block was when it was CAPTURED (a ScriptProcessor block is read as it is captured, a late worklet block is judged by its time).
       */
      const takeBlock = (
        raw: Float32Array,
        playbackTime: number | undefined,
        at: {
          readonly mutedAtCapture: boolean;
          readonly localAtCapture: boolean;
          readonly heard: boolean;
          readonly place: SampleCut | undefined;
        },
      ): void => {
        // Zeros stand in for a muted block, so the unit cadence goes on and no muted sample is ever buffered or interpolated.
        lastBlockAt = environment.now();
        const { mutedAtCapture, localAtCapture, heard: heardAtCapture, place: placeAtCapture } = at;
        const resampled = resample(mutedAtCapture ? new Float32Array(raw.length) : raw);
        // A muted or straddling block is zeros and stays so: it is never cancelled, never encoded as sound.
        const cancelled = mutedAtCapture ? undefined : echo?.cancel(resampled, captureContext, playbackTime);
        const fresh = cancelled?.out ?? resampled;
        const blockEcho = cancelled?.echo ?? 0;
        straddles = false;
        const joined = new Float32Array(queue.length + fresh.length);
        joined.set(queue, 0);
        joined.set(fresh, queue.length);
        // The same units of the microphone before the canceller, so barge-in can judge them as it would with no canceller.
        let rawJoined: Float32Array | undefined;
        if (cancelled !== undefined) {
          rawJoined = new Float32Array(rawQueue.length + resampled.length);
          rawJoined.set(rawQueue, 0);
          rawJoined.set(resampled, rawQueue.length);
        }
        let from = 0;
        let carried = queueEcho;
        // Sound heard while local only that is still waiting here (or held by the resampler) leaves in the first unit this block
        // completes: that unit is local, unless the page's voice ended by a release (a barge-in), whose sound goes out in order.
        // Anything held back: sound in the queue, a resampler that carries a sample between blocks, a canceller that runs behind.
        const holdsSound = queue.length > 0 || rate !== STREAM_SAMPLE_RATE || echo !== undefined;
        const carriesLocal = tainted && !localReleased && holdsSound;
        for (; from + UNIT_SAMPLES <= joined.length; from += UNIT_SAMPLES) {
          const unitSamples = toUnit(joined, from);
          const rawUnit =
            rawJoined !== undefined && from + UNIT_SAMPLES <= rawJoined.length ? toUnit(rawJoined, from) : undefined;
          // `raw` only where the canceller changed the unit: an unchanged unit is the microphone already.
          const changed = rawUnit !== undefined && rawUnit.some((sample, index) => sample !== unitSamples[index]);
          emit(
            unitSamples,
            mutedAtCapture,
            localAtCapture || (from === 0 && carriesLocal),
            heardAtCapture,
            placeAtCapture,
            Math.max(carried, blockEcho),
            changed ? rawUnit : undefined,
          );
          carried = 0;
        }
        tainted = localAtCapture || (tainted && from === 0);
        queueEcho = from < joined.length ? Math.max(carried, blockEcho) : 0;
        queue = joined.slice(from);
        // Uncancelled (muted, or no canceller), the raw sound IS the queue.
        rawQueue = rawJoined === undefined ? queue : rawJoined.slice(from);
      };
      // The node only runs while it is connected to an output; a gain of zero keeps the person from hearing themselves.
      const silent = captureContext.createGain();
      silent.gain.value = 0;
      silent.connect(captureContext.destination);
      /** Today's reader: a block is used when it is read. */
      const wireScript = (): void => {
        const processor = captureContext.createScriptProcessor(BLOCK, 1, 1);
        scriptNode = processor;
        node = processor;
        processor.onaudioprocess = event =>
          takeBlock(event.inputBuffer.getChannelData(0), event.playbackTime, {
            mutedAtCapture: muted || straddles,
            // Local only as the block is read; a release asked for is already the barge-in, not local.
            localAtCapture: localOnly && !releasing,
            heard: heardNow(),
            place: placeNow(),
          });
        source?.connect(processor);
        processor.connect(silent);
      };
      /** The worklet reader: a block is judged by the audio time it was captured at, however late it arrives. */
      const wireWorklet = (worklet: MicWorkletNode): void => {
        workletNode = worklet;
        node = worklet;
        /** Blocks the page has taken from this worklet, and where the last one ended: a gap between two is a hole the worklet dropped. */
        let taken = 0;
        let lastEnd: number | undefined;
        worklet.port.onmessage = event => {
          if (wanted !== generation || workletNode !== worklet) return; // a block of an old capture never reaches the new one
          const { samples, end } = event.data;
          const length = samples.length;
          const startAt = end - length / captureContext.sampleRate;
          const age = captureContext.currentTime - end;
          gotBlock = true;
          taken += 1;
          worklet.port.postMessage({ taken }); // what lets the worklet post more: it posts at most a few ahead of this
          if (lastEnd !== undefined && end - lastEnd > (1.5 * length) / captureContext.sampleRate) reset(); // never joined across a hole
          lastEnd = end;
          if (age > STALE_S) {
            // Too old to be the person's present: dropped, and handled like a pause until a fresh block comes.
            reset();
            if (!paused) {
              stalePaused = true;
              pause();
            }
            return;
          }
          if (stalePaused) {
            stalePaused = false;
            back();
          }
          const late = age > LATE_S;
          takeBlock(
            samples,
            // The canceller counts back two blocks from the playback time to find where the block began: hand it the block's own time.
            startAt + (2 * length) / captureContext.sampleRate,
            {
              // Everything before the Unmute (and a moment after) is zeros whenever it comes: the block's own time decides, not the order.
              mutedAtCapture: muted || startAt < silenceUntil,
              // A span a release ended is local up to the pre-roll before the release: what is later is the barge-in.
              localAtCapture: localSpans.some(
                span =>
                  startAt < (span.released === true ? span.to - PRE_ROLL_S : span.to) - TIME_EPS &&
                  end > span.from + TIME_EPS,
              ),
              // What was playing, and where the reply's sound was, belong to the moment of capture: a late block cannot say.
              heard: late ? false : heardNow(),
              place: late ? undefined : placeNow(),
            },
          );
        };
        source?.connect(worklet);
        worklet.connect(silent);
      };
      /** Back to today's reader for the rest of the call (never leaves the call without a microphone). */
      fallbackToScript = (why: string): void => {
        if (wanted !== generation || workletNode === undefined) return;
        const gone = workletNode;
        workletNode = undefined;
        gone.port.onmessage = null;
        source?.disconnect(gone);
        gone.disconnect();
        reset();
        wireScript();
        (environment.log ?? ignoreLine)(`voice microphone reader: script (${why})`);
      };
      let gotBlock = false;
      /** When a check first saw the context running with the worklet wired: a worklet gets FIRST_BLOCK_MS from then to deliver. */
      let runningSince: number | undefined;
      /** The module is loading; and when it began, and the answer a timeout gives in its place. */
      let loadingSince: number | undefined = environment.now();
      let timedOut: ((answer: { readonly kind: 'script'; readonly why: string }) => void) | undefined;
      // The capture is watched from here, BEFORE the module loads: a track that ends meanwhile is a pause like any other.
      report = onState ?? ignore;
      paused = false;
      lastBlockAt = environment.now();
      unwatch = [
        watchTracks(stream, reopen),
        environment.onVisibility(() => {
          if (paused && environment.visible()) void reopen();
        }),
        environment.repeat(() => {
          const now = environment.now();
          if (!paused && !environment.visible() && now - lastBlockAt > STALL_MS) pause();
          // A module that has not loaded in time is given up for today's reader; one that comes later is ignored.
          if (loadingSince !== undefined && now - loadingSince >= WORKLET_LOAD_MS)
            timedOut?.({
              kind: 'script',
              why: `loading the worklet took more than ${String(WORKLET_LOAD_MS / 1_000)} s`,
            });
          // A worklet that has not delivered a block a second after the context ran is given up for today's reader.
          if (workletNode === undefined || gotBlock) return;
          if (captureContext.state !== 'running') runningSince = undefined;
          else {
            runningSince ??= now;
            if (now - runningSince >= FIRST_BLOCK_MS) fallbackToScript('no block came in the first second');
          }
        }, STALL_CHECK_MS),
      ];
      const deadline = new Promise<{ readonly kind: 'script'; readonly why: string }>(resolve => {
        timedOut = resolve;
      });
      const wantsWorklet = await Promise.race([
        chooseWorklet(environment, captureContext, () => wanted === generation && loadingSince !== undefined),
        deadline,
      ]);
      loadingSince = undefined;
      // A stop (and a start after it) has freed this start's things itself, and the outer variables may be the next start's: leave them.
      if (wanted !== generation) return;
      if (wantsWorklet.kind === 'worklet') {
        wireWorklet(wantsWorklet.node);
        (environment.log ?? ignoreLine)('voice microphone reader: worklet');
      } else {
        wireScript();
        (environment.log ?? ignoreLine)(`voice microphone reader: script (${wantsWorklet.why})`);
      }
      lastBlockAt = environment.now();
      // A track that ended while the module loaded paused the call: the microphone is asked for again now there is a node to hang it on.
      if (paused && environment.visible()) void reopen();
    },
    stop() {
      generation += 1;
      echo?.drop();
      kept = [];
      localOnly = false;
      localSpans = [];
      releasing = false;
      stalePaused = false;
      for (const off of unwatch) off();
      unwatch = [];
      paused = false;
      report = ignore;
      if (scriptNode !== undefined) scriptNode.onaudioprocess = null;
      if (workletNode !== undefined) workletNode.port.onmessage = null;
      scriptNode = undefined;
      workletNode = undefined;
      fallbackToScript = ignore;
      source?.disconnect();
      node?.disconnect();
      letGo();
      for (const track of stream?.getTracks() ?? []) track.stop();
      void context?.close();
      node = undefined;
      source = undefined;
      stream = undefined;
      context = undefined;
      encoder?.close();
      encoder = undefined;
    },
  };
}

const ignoreLine = (line: string): void => readerLog?.(line);

/** Which reader this call uses, and (for the worklet) its node, loaded: or why today's. */
async function chooseWorklet(
  environment: MicEnvironment,
  context: AudioContext,
  /** Still wanted: a load that answers after its start was given up or stopped makes no node. */
  current: () => boolean,
): Promise<
  { readonly kind: 'worklet'; readonly node: MicWorkletNode } | { readonly kind: 'script'; readonly why: string }
> {
  const choice = environment.readerSwitch?.();
  if (choice === 'script') return { kind: 'script', why: "switched to it by localStorage['fy-voice-reader']" };
  // An environment that is not voice mode's has no worklet to choose, whatever the switch or the engine says.
  if (environment.noWorkletWhy !== undefined) return { kind: 'script', why: environment.noWorkletWhy };
  if (choice !== 'worklet') {
    if (MIC_READER !== 'worklet') return { kind: 'script', why: 'this build uses it' };
    if (environment.chromium?.() !== true) return { kind: 'script', why: "this browser's engine is not Chromium" };
  }
  if (environment.workletUrl === undefined || environment.workletNode === undefined)
    return { kind: 'script', why: 'this page has no worklet reader' };
  if (context.audioWorklet === undefined) return { kind: 'script', why: 'this browser has no audioWorklet' };
  try {
    const url = await environment.workletUrl();
    if (url === undefined) return { kind: 'script', why: 'this build has no worklet script' };
    await context.audioWorklet.addModule(url);
    if (!current()) return { kind: 'script', why: 'the start was given up while the worklet loaded' };
    return { kind: 'worklet', node: environment.workletNode(context) };
  } catch (cause) {
    return {
      kind: 'script',
      why: `loading the worklet failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    };
  }
}

/** One 640-sample unit of `joined` from `at`, as 16-bit samples. */
function toUnit(joined: Float32Array, at: number): Int16Array {
  const unit = new Int16Array(UNIT_SAMPLES);
  for (let index = 0; index < UNIT_SAMPLES; index += 1)
    unit[index] = Math.max(-32768, Math.min(32767, Math.round((joined[at + index] ?? 0) * 32768)));
  return unit;
}

/**
 * Voice mode's microphone: the real one, cancelled against the page's one played-sound timeline. The moment it is open the page's
 * reply output is opened again (`reopenVoiceOutput`): the tap made it before the microphone, so Chrome on Android would play the
 * reply as media instead of as a voice call, which the phone's own echo canceller may not hear.
 */
export const voiceModeMic = (): MicSource & { resume(): Promise<void> } =>
  browserMic(undefined, undefined, echoReference, reopenVoiceOutput, true);

/** Chromium's engine (Chrome and Edge, desktop and Android), not a WebKit one: every browser on an iPhone or iPad is Safari inside. */
function chromiumEngine(): boolean {
  const agent = navigator.userAgent;
  if (/iPhone|iPad|iPod|CriOS|EdgiOS|FxiOS/u.test(agent)) return false;
  if (/Macintosh/u.test(agent) && navigator.maxTouchPoints > 1) return false; // an iPad that says it is a Mac
  const brands = (navigator as { userAgentData?: { brands?: readonly { brand: string }[] } }).userAgentData?.brands;
  return brands?.some(({ brand }) => brand === 'Chromium') ?? /Chrome\/|Edg\//u.test(agent);
}

function browserEnvironment(voice: boolean): MicEnvironment {
  return {
    // Only voice mode's own microphone reads with a worklet; the talk test in Settings and dictation read as they always did.
    ...(voice
      ? {
          workletUrl: async () =>
            workletUrlLoader === undefined ? undefined : trustedWorkerUrl(await workletUrlLoader()),
          workletNode: (context: AudioContext) =>
            new AudioWorkletNode(context, 'fy-mic', {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              channelCount: 1,
            }) as MicWorkletNode,
          chromium: chromiumEngine,
        }
      : { noWorkletWhy: "this microphone is not voice mode's" }),
    readerSwitch: () => {
      try {
        return localStorage.getItem('fy-voice-reader') ?? undefined;
      } catch {
        return undefined;
      }
    },
    getUserMedia: async constraints => await navigator.mediaDevices.getUserMedia(constraints),
    createContext: sampleRate => new AudioContext({ sampleRate }),
    permission: async () => {
      try {
        return (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state;
      } catch {
        return undefined; // some browsers do not name the microphone here
      }
    },
    visible: () => document.visibilityState !== 'hidden',
    onVisibility: listener => {
      document.addEventListener('visibilitychange', listener);
      return () => document.removeEventListener('visibilitychange', listener);
    },
    now: () => performance.now(),
    repeat: (run, ms) => {
      const timer = setInterval(run, ms);
      return () => clearInterval(timer);
    },
  };
}

/**
 * A microphone that hears nothing: one unit of silence every 40 ms, on a timer. A stream that only LISTENS TO the machine
 * (the reply voice's sample) still has to send its 40 ms units, because the machine ends a stream that goes quiet, and it
 * must not open the real microphone for it: nothing of the room leaves the device. Its one packet is silence encoded once.
 */
export function silentMic(openEncoder: OpenEncoder = linkClass => createPacketEncoder(linkClass)): MicSource {
  let timer: ReturnType<typeof setInterval> | undefined;
  let generation = 0;
  return {
    async start(onUnit, linkClass) {
      const wanted = generation;
      const encoder = await openEncoder(linkClass);
      const silence = await encoder.encode(new Int16Array(UNIT_SAMPLES));
      encoder.close();
      if (wanted !== generation) return;
      timer = setInterval(() => onUnit({ samples: new Int16Array(UNIT_SAMPLES), packet: silence }), 40);
    },
    // Silence is all it ever sends, so there is nothing for a mute to change.
    setMuted: () => undefined,
    stop() {
      generation += 1;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
  };
}
