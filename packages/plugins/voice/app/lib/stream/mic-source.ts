import {
  type LinkClass,
  PRE_ROLL_UNITS,
  type SampleCut,
  STREAM_SAMPLE_RATE,
  UNIT_SAMPLES,
} from '../../../contract/index.ts';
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
}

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
 * After an Unmute (or a microphone that came back) this much of the new sound goes as zeros (seconds). The reader is a new one then, so
 * nothing it read before is left; this is for the sound still ON ITS WAY from the microphone to the page (up to 84 ms measured in Chrome).
 */
const ON_ITS_WAY_S = 0.15;

/**
 * How long sound may be on its way from `captured`'s microphone, seconds: {@link ON_ITS_WAY_S}, or what the browser says of the track and
 * 50 ms where that is more. A wireless headset may add a delay of its own that no browser tells: it is not covered beyond this.
 */
const onItsWay = (captured: MediaStream | undefined): number =>
  Math.max(
    ON_ITS_WAY_S,
    ...(captured?.getTracks() ?? []).map(track => {
      const { latency } = (track.getSettings?.() ?? {}) as { latency?: number };
      return latency !== undefined && Number.isFinite(latency) ? latency + 0.05 : 0;
    }),
  );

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
 * 640-sample units, each encoded to its constant-size Opus packet here, before it goes anywhere (the stream only frames it). A ScriptProcessor, not an AudioWorklet, on purpose: a worklet is a second script the page policy would
 * have to allow, and this one runs on the same schedule the whole time the mic is open, which is what the stream needs.
 */
export function browserMic(
  environment: MicEnvironment = browserEnvironment(),
  openEncoder: OpenEncoder = linkClass => createPacketEncoder(linkClass),
  echo?: MicEcho,
  /** Told the moment the capture is granted (the microphone is open), before the encoder is made; a promise it returns is awaited before any sound is captured. */
  live: () => void | Promise<void> = ignore,
): MicSource & { resume(): Promise<void> } {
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
      switchTracks();
      return true;
    }
    // Stopped while the browser was still asking: the capture it now hands over is released before anything is built on it.
    for (const track of answer.getTracks()) track.stop();
    return false;
  };
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let node: ScriptProcessorNode | undefined;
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
  /** Seconds of sound still to be made zeros after an Unmute or a reopen ({@link onItsWay}). */
  let blank = 0;
  /** Counts the {@link cutOff}s: a unit captured before one never leaves with its sound, also when its encode ends after the Unmute. */
  let cuts = 0;
  /**
   * Puts a NEW reader on the capture and drops the old one with every block it still holds; set by `start`. An event says nothing usable
   * of when its block was captured (Chrome's `playbackTime` is made when the block is READ), and a page that is held reads blocks up to
   * a quarter of a second late, so "the first block after Unmute" is not enough: only a reader made at the Unmute cannot hold older sound.
   */
  let newReader: () => void = ignore;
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
    resample = resampler(rate, STREAM_SAMPLE_RATE);
    echo?.drop();
  };
  /** Nothing captured until now leaves with its sound: not what was kept, not what waits in a buffer, not what is being encoded. */
  const cutOff = (): void => {
    cuts += 1;
    kept = [];
    reset();
  };
  /** The sound begins anew (an Unmute, a track that comes back, a reopen): nothing the old reader still holds, nor what was on its way. */
  const beginAnew = (): void => {
    newReader();
    blank = onItsWay(stream);
    cutOff();
  };
  /**
   * MUTE AT THE SOURCE: a muted capture's tracks are off, so the browser itself hands out silence and whatever queues behind the track (a
   * busy computer can hold sound there for long) is silence already. It says nothing to {@link watchTracks}: that is the system's own mute.
   */
  const switchTracks = (): void => {
    // The one granted for a call that is still starting too.
    for (const capture of [stream, granted]) for (const track of capture?.getTracks() ?? []) track.enabled = !muted;
  };
  const pause = (): void => {
    if (paused) return;
    paused = true;
    cutOff();
    report({ paused: true });
  };
  const back = (): void => {
    if (!paused) return;
    paused = false;
    lastBlockAt = environment.now();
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
        on('mute', pause),
        on('unmute', () => {
          if (!paused || !environment.visible() || track.readyState !== 'live') return;
          beginAnew();
          back();
        }),
        on('ended', () => {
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
    switchTracks();
    source = context.createMediaStreamSource(granted);
    beginAnew();
    unwatch[0] = watchTracks(granted, reopen);
    void context.resume().catch(ignore);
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
        localOnly = next;
        // Leaving local-only without a release (the voice ended on its own): what was kept is never sent.
        if (!next) kept = [];
      }
    },
    release() {
      // Nothing is kept unless the microphone is local only, and one release at a time.
      if (releasing || !localOnly) return;
      releasing = true;
      afterRelease = false;
      queueRelease();
    },
    setMuted(next) {
      if (next === muted) return;
      muted = next;
      switchTracks();
      // Nothing captured before a Mute leaves the device, and nothing captured before an Unmute.
      if (next) cutOff();
      else beginAnew();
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
      // The SECOND frame of zeros: a fresh encoder's first one decodes as a faint noise (about -28 dBFS), again at each repeat.
      let silence: Uint8Array;
      try {
        await opened.encode(new Int16Array(UNIT_SAMPLES));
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
      const emit = (
        samples: Int16Array,
        mutedAtCapture: boolean,
        heard: boolean,
        place: SampleCut | undefined,
        echo: number,
        raw: Int16Array | undefined,
      ): void => {
        const cutsAtCapture = cuts;
        encoding = encoding
          .then(async () => {
            if (wanted !== generation) return;
            const packet = mutedAtCapture ? silence : await opened.encode(samples);
            if (wanted !== generation) return;
            // `heard` is what it was at CAPTURE, carried through the encode (and the keep below), never read again here.
            const stamp = place === undefined ? {} : { place };
            if (muted || cutsAtCapture !== cuts)
              onUnit({ samples: new Int16Array(UNIT_SAMPLES), packet: silence, silent: true, heard, ...stamp });
            else if (localOnly) {
              // The page hears the real sound; the machine is sent silence, and the real unit is kept for a barge-in.
              if (!mutedAtCapture) {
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
          });
      };
      queueRelease = () => {
        encoding = encoding.then(() => {
          const burst = kept;
          kept = [];
          localOnly = afterRelease;
          releasing = false;
          if (wanted !== generation || muted) return;
          // The kept sound goes first, in the order it was heard; live audio follows it.
          for (const unit of burst) onUnit({ ...unit, preRoll: true });
        });
      };
      stream = granted;
      granted = undefined;
      switchTracks();
      // An Unmute before there was a capture could not ask it how long its sound needs.
      if (blank > 0) blank = onItsWay(stream);
      const captureContext = environment.createContext(STREAM_SAMPLE_RATE);
      context = captureContext;
      source = captureContext.createMediaStreamSource(stream);
      rate = captureContext.sampleRate;
      reset();
      const read = (event: AudioProcessingEvent): void => {
        // Zeros stand in for a muted block, so the unit cadence goes on and no muted sample is ever buffered or interpolated.
        lastBlockAt = environment.now();
        const raw = event.inputBuffer.getChannelData(0);
        // How much of the block is zeros: all of it while muted or paused (a block may come between the system's pause and the panel's
        // Mute), its first samples where the Unmute was a moment ago.
        const cut = muted || paused ? raw.length : Math.min(raw.length, Math.ceil(blank * rate - 1e-6));
        blank = Math.max(0, blank - raw.length / rate);
        const mutedAtCapture = cut === raw.length;
        const heardAtCapture = heardNow();
        const placeAtCapture = placeNow();
        const resampled = resample(cut === 0 ? raw : Float32Array.from(raw).fill(0, 0, cut));
        // A muted block is zeros and stays so: it is never cancelled, never encoded as sound.
        const cancelled = mutedAtCapture ? undefined : echo?.cancel(resampled, captureContext, event.playbackTime);
        let fresh = cancelled?.out ?? resampled;
        if (cut > 0 && cancelled !== undefined) {
          // A block blanked in part is cancelled for the sound it holds; its zeros stay zeros, whatever the canceller made of them.
          const sound = resampled.findIndex(sample => sample !== 0);
          fresh = Float32Array.from(fresh).fill(0, 0, sound === -1 ? undefined : sound);
        }
        const blockEcho = cancelled?.echo ?? 0;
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
        let at = 0;
        let carried = queueEcho;
        for (; at + UNIT_SAMPLES <= joined.length; at += UNIT_SAMPLES) {
          const unitSamples = toUnit(joined, at);
          const rawUnit =
            rawJoined !== undefined && at + UNIT_SAMPLES <= rawJoined.length ? toUnit(rawJoined, at) : undefined;
          // `raw` only where the canceller changed the unit: an unchanged unit is the microphone already.
          const changed = rawUnit !== undefined && rawUnit.some((sample, index) => sample !== unitSamples[index]);
          emit(
            unitSamples,
            mutedAtCapture || (cut > 0 && unitSamples.every(sample => sample === 0)),
            heardAtCapture,
            placeAtCapture,
            Math.max(carried, blockEcho),
            changed ? rawUnit : undefined,
          );
          carried = 0;
        }
        queueEcho = at < joined.length ? Math.max(carried, blockEcho) : 0;
        queue = joined.slice(at);
        // Uncancelled (muted, or no canceller), the raw sound IS the queue.
        rawQueue = rawJoined === undefined ? queue : rawJoined.slice(at);
      };
      // The node only runs while it is connected to an output; a gain of zero keeps the person from hearing themselves.
      const silent = context.createGain();
      silent.gain.value = 0;
      silent.connect(context.destination);
      newReader = () => {
        const next = captureContext.createScriptProcessor(2048, 1, 1);
        if (node !== undefined) {
          node.onaudioprocess = null;
          source?.disconnect();
          node.disconnect();
        }
        node = next;
        next.onaudioprocess = read;
        source?.connect(next);
        next.connect(silent);
      };
      newReader();
      report = onState ?? ignore;
      paused = false;
      lastBlockAt = environment.now();
      unwatch = [
        watchTracks(stream, reopen),
        environment.onVisibility(() => {
          if (paused && environment.visible()) void reopen();
        }),
        environment.repeat(() => {
          if (!paused && !environment.visible() && environment.now() - lastBlockAt > STALL_MS) pause();
        }, STALL_CHECK_MS),
      ];
    },
    stop() {
      generation += 1;
      echo?.drop();
      kept = [];
      localOnly = false;
      releasing = false;
      for (const off of unwatch) off();
      unwatch = [];
      paused = false;
      report = ignore;
      newReader = ignore;
      if (node !== undefined) node.onaudioprocess = null;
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
  browserMic(undefined, undefined, echoReference, reopenVoiceOutput);

function browserEnvironment(): MicEnvironment {
  return {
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
