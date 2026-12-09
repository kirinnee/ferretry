import { UNIT_SAMPLES, type UplinkUnit } from '../../../contract/index.ts';
import type { SampleBuffer } from './samples.ts';
import type { StreamCodec } from './opus.ts';

/**
 * THE UPLINK'S SOUND (V-2): units wait here, in arrival order, for the voice host to decode their Opus packets (one call takes
 * everything that has waited). A unit counts as received, and its control (mute, unmute) takes effect, only when its sound is in
 * the buffer, so what the machine says it has looked at (`scanned`) never runs ahead of the audio.
 */
export class Uplink {
  /** Whether the device is muted: its units are silence by contract and never reach the buffer. */
  muted = false;
  /** How many units have been decoded and counted. */
  unitsIn = 0;
  private readonly inbox: UplinkUnit[] = [];
  private pumping = false;

  constructor(
    private readonly deps: {
      readonly codec: () => StreamCodec | undefined;
      readonly stopped: () => boolean;
      /** The codec stopped or answered a buffer of the wrong size. */
      readonly failed: () => void;
      readonly samples: SampleBuffer;
      /** The most sound ever held, so a stuck engine call cannot grow memory without bound: the excess is dropped. */
      readonly cap: number;
    },
  ) {}

  push(unit: UplinkUnit): void {
    this.inbox.push(unit);
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.deps.stopped() && this.inbox.length > 0) {
        const batch = this.inbox.splice(0);
        const codec = this.deps.codec();
        if (codec === undefined) return;
        let decoded: Int16Array;
        try {
          decoded = await codec.decode(batch.map(unit => unit.packet));
        } catch {
          this.deps.failed();
          return;
        }
        if (this.deps.stopped()) return;
        if (decoded.length !== batch.length * UNIT_SAMPLES) {
          this.deps.failed();
          return;
        }
        for (const [index, unit] of batch.entries()) {
          this.unitsIn += 1;
          if (unit.control === 'muted') this.muted = true;
          if (unit.control === 'unmuted') this.muted = false;
          if (this.muted || unit.control === 'muted') continue;
          const samples = decoded.subarray(index * UNIT_SAMPLES, (index + 1) * UNIT_SAMPLES);
          const room = this.deps.cap - this.deps.samples.length;
          if (room >= samples.length) this.deps.samples.append(samples);
          else if (room > 0) this.deps.samples.append(samples.subarray(0, room));
        }
      }
    } finally {
      this.pumping = false;
    }
  }
}
