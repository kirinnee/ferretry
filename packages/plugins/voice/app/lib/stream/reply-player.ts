import { type PlayedCounts, STREAM_SAMPLE_RATE } from '../../../contract/index.ts';
import { type EchoReference, echoReference } from './echo-reference.ts';
import { sharedOutputContext, wakeVoiceOutput } from './media-output.ts';
import { createPacketDecoder, type PacketDecoder } from './opus-decoder.ts';
import type { PausableReplyPlayer } from './pausable-player.ts';
import { PlayTally } from './play-counts.ts';

/** Opens the Opus decoder (WebCodecs or the worker, `opus-decoder.ts`); a suite gives its own. */
export type OpenDecoder = () => Promise<PacketDecoder>;

/** The slice of the browser's audio this file touches, so a suite can stand one in. */
export interface PlayerContext {
  readonly currentTime: number;
  /** Seconds between a sample being scheduled and the person hearing it; absent where the browser does not say. */
  readonly outputLatency?: number;
  /** Seconds a reply's sound is heard later than `outputLatency` alone says, because it plays through the local loopback; absent or 0: the direct route. */
  readonly replyLagS?: number;
  /** Non-null from the tap that starts voice mode until the output's route has settled (only where the loopback was chosen). */
  settling?(): Promise<void> | null;
  readonly state: string;
  /** The output clock paired with a `performance.now()` reading (`AudioContext.getOutputTimestamp`), where the browser has it. */
  getOutputTimestamp?(): { readonly contextTime?: number; readonly performanceTime?: number };
  readonly destination: unknown;
  resume(): Promise<void>;
  /** Freezes the audio clock (`AudioContext.suspend`); a context that cannot leaves it out and the player does not pause. */
  suspend?(): Promise<void>;
  close(): Promise<void>;
  createBuffer(
    channels: number,
    length: number,
    sampleRate: number,
  ): {
    copyToChannel(source: Float32Array, channel: number): void;
    readonly duration: number;
  };
  createBufferSource(): {
    buffer: unknown;
    connect(destination: unknown): void;
    start(when: number): void;
    stop(): void;
    onended: (() => void) | null;
  };
}

/** What the echo canceller is told of the sound the player plays: each piece as it is scheduled, and the moment a stop cuts the rest. */
export interface SoundListener {
  /** `samples` (16 kHz) were scheduled to start at `at`, seconds on the context's clock. */
  onSound(samples: Float32Array, at: number): void;
  /** The player stopped at `at`: nothing scheduled after it will be heard. */
  onCut(at: number): void;
}

/** Sound is scheduled this far ahead of "now" at the start of a line, so the next unit lands before the last one ends. */
export const PLAYBACK_LEAD_S = 0.15;

/**
 * Plays the machine's reply sound as it arrives: each unit's Opus packets are decoded here (in order) and its 200 ms of audio is
 * scheduled to start exactly where the last one ended, so the speech is gapless whatever the carrier's jitter, and a unit that arrives late leaves the gap the machine
 * itself left. It must be created INSIDE the tap that starts voice mode: a browser (iOS above all) lets sound start only
 * from a gesture, and one context unlocked there lasts the whole chat.
 */
export function createReplyPlayer(
  given?: PlayerContext,
  openDecoder: OpenDecoder = () => createPacketDecoder(),
  onFailed: () => void = () => undefined,
  listener?: SoundListener,
): PausableReplyPlayer {
  // With no context given it makes its own and closes it; the voice-mode panel gives it the page's one output (`createVoiceModePlayer`).
  const context: PlayerContext = given ?? browserContext();
  /**
   * The decoder opens NOW, inside the tap, not on the first sound: the first sound never waits for it, and a decoder this device cannot
   * open is known (`failed`, `onFailed`) before any reply, so the caller can say so and use the device's own voice instead of
   * playing nothing. Sound that arrives while it opens waits for it, in order.
   */
  let broken = false;
  const decoder: Promise<PacketDecoder> = openDecoder();
  decoder.catch(() => {
    broken = true;
    onFailed();
  });
  /** Bumped by every stop: sound still being decoded when it changed belongs to a reply that was cut off, and is never scheduled. */
  let generation = 0;
  /** Decoding is one at a time, in arrival order, so a later unit never plays before an earlier one. */
  let decoding: Promise<void> = Promise.resolve();
  /** Samples handed to `play` and not yet scheduled (still decoding): sound the person has yet to hear, so `remainingMs` counts it. */
  let undecoded = 0;
  let nextAt = 0;
  /** Where the current run of sound begins (context seconds): the loopback's "heard" window opens there, not when the sound is scheduled. */
  let runStart: number | undefined;
  /** The person's sound is paused: the context is suspended and nothing may wake it until `resume` or `stop`. */
  let paused = false;
  /** Pieces of sound that really reached the output: a decoder that opens but fails on every packet leaves this at 0. */
  let scheduledPieces = 0;
  /** What the person heard of the holes, counted as each piece is scheduled (`play-counts.ts`). */
  const tally = new PlayTally(PLAYBACK_LEAD_S);
  const playing = new Set<{ stop(): void }>();
  /** Sound scheduled and not yet wholly heard, in order, and the sound already heard of the line that came before them. */
  const queue: { readonly id: number; readonly at: number; readonly samples: number }[] = [];
  let done: { id: number; samples: number } | undefined;
  /** The moment the person hears now: what the context is at, less what the output still holds. */
  const heardNow = (): number => context.currentTime - (context.outputLatency ?? 0);
  const prune = (now: number): void => {
    for (
      let head = queue[0];
      head !== undefined && head.at + head.samples / STREAM_SAMPLE_RATE <= now;
      head = queue[0]
    ) {
      done = { id: head.id, samples: (done?.id === head.id ? done.samples : 0) + head.samples };
      queue.shift();
    }
  };
  void context.resume().catch(() => undefined);
  const schedule = (samples: Float32Array, id: number): void => {
    if (samples.length === 0) return;
    prune(heardNow());
    if (!paused && context.state === 'suspended') void context.resume().catch(() => undefined);
    const buffer = context.createBuffer(1, samples.length, STREAM_SAMPLE_RATE);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const at = Math.max(context.currentTime + PLAYBACK_LEAD_S, nextAt);
    if (runStart === undefined || nextAt <= heardNow()) runStart = at;
    source.onended = () => playing.delete(source);
    playing.add(source);
    source.start(at);
    listener?.onSound(samples, at);
    // `running`: the page's output was playing, or the person paused it on purpose (a pause is no sleep and leaves no hole: the clock stands still).
    tally.scheduled(id, at, samples.length / STREAM_SAMPLE_RATE, paused || context.state === 'running');
    queue.push({ id, at, samples: samples.length });
    scheduledPieces += 1;
    nextAt = at + samples.length / STREAM_SAMPLE_RATE;
  };
  return {
    play(packets, soundSamples, id) {
      if (packets.length === 0) return;
      const wanted = generation;
      undecoded += soundSamples;
      decoding = decoding
        .then(async () => {
          const frames: Float32Array[] = [];
          try {
            const open = await decoder;
            for (const packet of packets) frames.push(await open.decode(packet));
          } finally {
            // A stop already forgot it; otherwise it is scheduled just below, or never will be (a packet that would not decode).
            if (wanted === generation) undecoded -= soundSamples;
          }
          if (wanted !== generation) return;
          const samples = new Float32Array(frames.reduce((sum, frame) => sum + frame.length, 0));
          let at = 0;
          for (const frame of frames) {
            samples.set(frame, at);
            at += frame.length;
          }
          schedule(samples.subarray(0, Math.min(soundSamples, samples.length)), id);
        })
        .catch(() => {
          // A stop already forgot this sound; otherwise the person never heard it, and the count says it does not know.
          if (wanted === generation) tally.undecodable();
        });
    },
    position() {
      const now = heardNow();
      prune(now);
      const head = queue[0];
      if (head === undefined) return done;
      const into = Math.min(head.samples, Math.max(0, Math.round((now - head.at) * STREAM_SAMPLE_RATE)));
      return { id: head.id, samples: (done?.id === head.id ? done.samples : 0) + into };
    },
    pause() {
      if (paused || context.suspend === undefined) return;
      paused = true;
      void context.suspend().catch(() => undefined);
    },
    resume() {
      if (!paused) return;
      paused = false;
      void context.resume().catch(() => undefined);
    },
    paused: () => paused,
    stop() {
      if (paused) {
        paused = false;
        void context.resume().catch(() => undefined);
      }
      generation += 1;
      tally.stopped();
      listener?.onCut(context.currentTime);
      for (const source of playing) {
        try {
          source.stop();
        } catch {
          // Already ended: nothing left to stop.
        }
      }
      playing.clear();
      queue.length = 0;
      done = undefined;
      undecoded = 0;
      nextAt = 0;
      runStart = undefined;
    },
    // Sound still being decoded is waiting to be heard too: a line is never "played" while its sound has yet to be scheduled.
    remainingMs: () => Math.max(0, nextAt - context.currentTime) * 1000 + (undecoded / STREAM_SAMPLE_RATE) * 1000,
    heardMs: () => {
      // Direct (no lag): the clock it has always had. Through the loopback the reply is audible only from `runStart` plus the lag and
      // is wholly heard once the receiver has played out the queue's end, so arming starts late and disarming ends late by the same lag.
      if ((context.replyLagS ?? 0) === 0) return Math.max(0, nextAt - context.currentTime) * 1000;
      const now = heardNow();
      return runStart === undefined || now < runStart ? 0 : Math.max(0, nextAt - now) * 1000;
    },
    failed: () => broken,
    playCounts: (): PlayedCounts => tally.counts(),
    countFromNow: () => tally.reset(),
    lineAsked: (line: number) => tally.asked(line, context.currentTime),
    ready: () => context.settling?.() ?? null,
    scheduled: () => scheduledPieces,
    close() {
      this.stop();
      void decoder.then(
        open => open.close(),
        () => undefined,
      );
      void context.close().catch(() => undefined);
    },
  };
}

function browserContext(): PlayerContext {
  return new AudioContext() as unknown as PlayerContext;
}

/**
 * The reply player of VOICE MODE (V-11): it sounds through the page's one `<audio>` output that the Voice button's tap started, so
 * the earcons and the reply share it, and each reply it starts plays that element again if the OS paused it. Closing it leaves that
 * output open. Where there is no such output (no audio) it makes its own, like any other player. Everything that is not voice
 * mode (Settings › Voice › Hear it) uses {@link createReplyPlayer} with no context, so it never writes into a paused element.
 */
export function createVoiceModePlayer(
  openDecoder?: OpenDecoder,
  reference: Pick<EchoReference, 'bind' | 'note' | 'cut'> = echoReference,
): PausableReplyPlayer {
  const output = sharedOutputContext();
  // Only this player is cancelled out of the microphone: Settings › Hear it plays with the microphone closed and never notes.
  if (output !== null) reference.bind(output);
  const inner = createReplyPlayer(
    output ?? undefined,
    openDecoder,
    undefined,
    output === null
      ? undefined
      : { onSound: (samples, at) => reference.note(samples, at), onCut: at => reference.cut(at) },
  );
  return {
    ...inner,
    play(packets, soundSamples, id) {
      // A paused output is asleep on purpose: new sound waits for the resume, it must not wake the page's output.
      if (inner.paused?.() !== true) wakeVoiceOutput();
      inner.play(packets, soundSamples, id);
    },
  };
}
