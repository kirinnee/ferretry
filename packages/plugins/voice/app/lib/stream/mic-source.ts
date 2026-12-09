import { type LinkClass, STREAM_SAMPLE_RATE, UNIT_SAMPLES } from '../../../contract/index.ts';
import { createPacketEncoder, type PacketEncoder } from './opus-encoder.ts';
import type { MicSource } from './voice-stream.ts';

/** Opens the Opus encoder of a class: WebCodecs or the worker (`opus-encoder.ts`); a suite gives its own. */
export type OpenEncoder = (linkClass: LinkClass) => Promise<PacketEncoder>;

/** What the browser gives, narrowed to what this file touches so a suite can stand one in. */
export interface MicEnvironment {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  createContext(sampleRate: number): AudioContext;
}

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
 * The real microphone: echo cancellation on (voice mode keeps the mic open while the machine speaks), 16 kHz mono, in
 * 640-sample units, each encoded to its constant-size Opus packet here, before it goes anywhere (the stream only frames it). A ScriptProcessor, not an AudioWorklet, on purpose: a worklet is a second script the page policy would
 * have to allow, and this one runs on the same schedule the whole time the mic is open, which is what the stream needs.
 */
export function browserMic(
  environment: MicEnvironment = browserEnvironment(),
  openEncoder: OpenEncoder = linkClass => createPacketEncoder(linkClass),
): MicSource {
  let encoder: PacketEncoder | undefined;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let node: ScriptProcessorNode | undefined;
  /** Bumped by every `stop`: a permission prompt answered after it belongs to a microphone nobody wants any more. */
  let generation = 0;
  let rate = STREAM_SAMPLE_RATE;
  let resample = resampler(rate, STREAM_SAMPLE_RATE);
  let queue = new Float32Array(0);
  /** Muted time is zero samples, made HERE where the audio is captured, before any of it is buffered or resampled. */
  let muted = false;
  /** The first block after Unmute may hold audio captured while muted (a block is up to 128 ms old), so it is sent as zeros. */
  let straddles = false;
  /** Pending samples and resampler state belong to one side of a mute edge: neither crosses it. */
  const reset = (): void => {
    queue = new Float32Array(0);
    resample = resampler(rate, STREAM_SAMPLE_RATE);
  };
  return {
    setMuted(next) {
      if (next === muted) return;
      muted = next;
      straddles = !next;
      reset();
    },
    async start(onUnit, linkClass, onFailed) {
      const wanted = generation;
      const granted = await environment.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (wanted !== generation) {
        // Stopped while the browser was still asking: the capture it now hands over is released before anything is built on it.
        for (const track of granted.getTracks()) track.stop();
        return;
      }
      const opened = await openEncoder(linkClass);
      if (wanted !== generation) {
        opened.close();
        for (const track of granted.getTracks()) track.stop();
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
        for (const track of granted.getTracks()) track.stop();
        return;
      }
      if (wanted !== generation) {
        opened.close();
        for (const track of granted.getTracks()) track.stop();
        return;
      }
      /** Units go out in the order they were captured, each after its own encode. */
      let encoding: Promise<void> = Promise.resolve();
      const emit = (samples: Int16Array, mutedAtCapture: boolean): void => {
        encoding = encoding
          .then(async () => {
            if (wanted !== generation) return;
            const packet = mutedAtCapture ? silence : await opened.encode(samples);
            if (wanted !== generation) return;
            if (muted) onUnit({ samples: new Int16Array(UNIT_SAMPLES), packet: silence });
            else onUnit({ samples, packet });
          })
          .catch((cause: unknown) => {
            if (wanted === generation) onFailed(cause);
          });
      };
      stream = granted;
      context = environment.createContext(STREAM_SAMPLE_RATE);
      const source = context.createMediaStreamSource(stream);
      node = context.createScriptProcessor(2048, 1, 1);
      rate = context.sampleRate;
      reset();
      node.onaudioprocess = event => {
        // Zeros stand in for a muted block, so the unit cadence goes on and no muted sample is ever buffered or interpolated.
        const raw = event.inputBuffer.getChannelData(0);
        const mutedAtCapture = muted || straddles;
        const fresh = resample(mutedAtCapture ? new Float32Array(raw.length) : raw);
        straddles = false;
        const joined = new Float32Array(queue.length + fresh.length);
        joined.set(queue, 0);
        joined.set(fresh, queue.length);
        let at = 0;
        for (; at + UNIT_SAMPLES <= joined.length; at += UNIT_SAMPLES) {
          const unitSamples = new Int16Array(UNIT_SAMPLES);
          for (let index = 0; index < UNIT_SAMPLES; index += 1)
            unitSamples[index] = Math.max(-32768, Math.min(32767, Math.round((joined[at + index] ?? 0) * 32768)));
          emit(unitSamples, mutedAtCapture);
        }
        queue = joined.slice(at);
      };
      // The node only runs while it is connected to an output; a gain of zero keeps the person from hearing themselves.
      const silent = context.createGain();
      silent.gain.value = 0;
      source.connect(node);
      node.connect(silent);
      silent.connect(context.destination);
    },
    stop() {
      generation += 1;
      if (node !== undefined) node.onaudioprocess = null;
      node?.disconnect();
      for (const track of stream?.getTracks() ?? []) track.stop();
      void context?.close();
      node = undefined;
      stream = undefined;
      context = undefined;
      encoder?.close();
      encoder = undefined;
    },
  };
}

function browserEnvironment(): MicEnvironment {
  return {
    getUserMedia: async constraints => await navigator.mediaDevices.getUserMedia(constraints),
    createContext: sampleRate => new AudioContext({ sampleRate }),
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
