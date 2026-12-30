import { UNIT_SAMPLES, type UplinkUnit } from '../../../contract/index.ts';
import type { SampleBuffer } from './samples.ts';
import type { StreamCodec } from './opus.ts';

/**
 * THE UPLINK'S SOUND (V-2): units wait here, in arrival order, for the voice host to decode their Opus packets (one call takes
 * everything that has waited). A unit counts as received, and its control (mute, unmute) takes effect, only when its sound is in
 * the buffer, so what the machine says it has looked at (`scanned`) never runs ahead of the audio. An `end` unit waits its turn in
 * the same line: while the socket stays open, the stream ends only after every unit sent before it has been decoded and counted. The
 * phone's End closes the socket right after the `end` unit, and a close finishes the stream at once (a decode still pending is
 * dropped), so the phone's drain before a switch or hand-off, not this order, is what keeps the person's words.
 */
/** A unit as it arrived, with its index on the phone's capture clock (`capture.ts`). */
interface Arrived {
  readonly unit: UplinkUnit;
  readonly captured: number;
}

export class Uplink {
  /** Whether the device is muted: its units are silence by contract and never reach the buffer. */
  muted = false;
  /** How many units have been decoded and counted. */
  unitsIn = 0;
  /** How many mutes have been taken: a mute ends the sentence it falls in, so what comes after it is a new one. */
  mutes = 0;
  private readonly inbox: Arrived[] = [];
  private pumping = false;

  constructor(
    private readonly deps: {
      readonly codec: () => StreamCodec | undefined;
      readonly stopped: () => boolean;
      /** The codec stopped or answered a buffer of the wrong size. */
      readonly failed: () => void;
      /** The `end` unit's turn came: everything sent before it is in. Called once, and nothing after it is looked at. */
      readonly ended: () => void;
      readonly samples: SampleBuffer;
      /** The most sound ever held, so a stuck engine call cannot grow memory without bound: the excess is dropped. */
      readonly cap: number;
      /** Each unit's sound as it reaches the buffer, with its index on the capture clock (the keyword spotter's ears). */
      readonly heard?: (samples: Int16Array, captured: number) => void;
    },
  ) {}

  /** One unit, `captured` its index on the phone's capture clock. */
  push(unit: UplinkUnit, captured: number): void {
    // What waits undecoded has the same bound as what is decoded, over two minutes: the longest wait for a codec (hearing's answer, an old host
    // that will not go) is under half a minute, so whoever gets here waits for one that never comes.
    if (this.inbox.length * UNIT_SAMPLES >= this.deps.cap) {
      this.deps.failed();
      return;
    }
    this.inbox.push({ unit, captured });
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.deps.stopped() && this.inbox.length > 0) {
        const all = this.inbox.splice(0);
        const endAt = all.findIndex(entry => entry.unit.control === 'end');
        const batch = endAt < 0 ? all : all.slice(0, endAt);
        if (batch.length > 0) {
          const codec = this.deps.codec();
          if (codec === undefined) return;
          let decoded: Int16Array;
          try {
            decoded = await codec.decode(batch.map(entry => entry.unit.packet));
          } catch {
            this.deps.failed();
            return;
          }
          if (this.deps.stopped()) return;
          if (decoded.length !== batch.length * UNIT_SAMPLES) {
            this.deps.failed();
            return;
          }
          this.take(batch, decoded);
        }
        if (endAt >= 0) {
          this.deps.ended();
          return;
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private take(batch: readonly Arrived[], decoded: Int16Array): void {
    for (const [index, { unit, captured }] of batch.entries()) {
      this.unitsIn += 1;
      if (unit.control === 'muted') {
        this.muted = true;
        this.mutes += 1;
      }
      if (unit.control === 'unmuted') this.muted = false;
      if (this.muted || unit.control === 'muted') continue;
      const samples = decoded.subarray(index * UNIT_SAMPLES, (index + 1) * UNIT_SAMPLES);
      const room = this.deps.cap - this.deps.samples.length;
      if (room >= samples.length) this.deps.samples.append(samples, captured);
      else {
        if (room > 0) this.deps.samples.append(samples.subarray(0, room), captured);
        this.deps.samples.markHole(); // a turn that spans the hole must fail: it would be sent with a gap
      }
      this.deps.heard?.(samples, captured);
    }
  }
}
