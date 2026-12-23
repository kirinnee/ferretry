import { STREAM_SAMPLE_RATE, UNIT_SAMPLES } from '../../../contract/index.ts';

/** One second of audio, in samples. */
export const SECOND = STREAM_SAMPLE_RATE;

/** The audio a turn keeps ahead of its first speech (samples): where a turn's audio begins relative to its onset. */
export const LEAD_IN = Math.round(0.3 * SECOND);

/** A unit position closer than this to where the next unit should be is the next unit (not a gap). */
const FOLLOWS_WITHIN = 1e-6;

/** Where a stretch of the buffer sits on the phone's capture clock: the sample at `at` is unit `unit` (fractional). */
interface Placed {
  at: number;
  unit: number;
}

/**
 * The stream's audio, as 16 kHz floats in [-1, 1]. It only ever holds one turn plus a short lead-in, so it is bounded
 * by the turn cap; it grows by doubling and gives samples back from the front (`dropBefore`) as turns end.
 *
 * It also remembers WHEN each sample was captured, as its place among the phone's uplink units (`capture.ts`): muted units never
 * reach the buffer, so the buffer's own offsets are not the phone's clock, and a speech onset is placed by {@link unitAt}.
 */
export class SampleBuffer {
  private data = new Float32Array(SECOND * 10);
  private used = 0;
  /** Where sound was dropped at the cap (an index in the buffer, moving down with every cut), or `undefined`: a turn that spans it would go with a hole. */
  private hole: number | undefined;
  /** Each stretch that does not follow on from the one before (a mute, a dropped excess), oldest first. */
  private placed: Placed[] = [];

  get length(): number {
    return this.used;
  }

  /** Appends `samples`; `unit` is the uplink unit (on the phone's capture clock) its first sample belongs to, when known. */
  append(samples: Int16Array, unit?: number): void {
    if (unit !== undefined) {
      const last = this.placed.at(-1);
      // Fractions of a unit drift by about 1e-15 after a few cuts (`dropBefore`): an ordinary next unit must still "follow on", or it
      // would read as the gap a mute leaves.
      const follows =
        last !== undefined && Math.abs(last.unit + (this.used - last.at) / UNIT_SAMPLES - unit) < FOLLOWS_WITHIN;
      if (!follows) this.placed.push({ at: this.used, unit });
    }
    if (this.used + samples.length > this.data.length) {
      const grown = new Float32Array(Math.max(this.data.length * 2, this.used + samples.length));
      grown.set(this.data.subarray(0, this.used));
      this.data = grown;
    }
    for (let index = 0; index < samples.length; index += 1)
      this.data[this.used + index] = (samples[index] ?? 0) / 32768;
    this.used += samples.length;
  }

  /** The uplink unit (fractional) the sample at `index` was captured in, or `undefined` where nothing placed it. */
  unitAt(index: number): number | undefined {
    let found: Placed | undefined;
    for (const placed of this.placed) {
      if (placed.at > index) break;
      found = placed;
    }
    return found === undefined ? undefined : found.unit + (index - found.at) / UNIT_SAMPLES;
  }

  /** Sound is dropped at the cap now: the hole is at the end of what is kept (the first of several stays). */
  markHole(): void {
    this.hole ??= this.used;
  }

  /** Where the hole is, or `undefined`. */
  holeAt(): number | undefined {
    return this.hole;
  }

  /** What follows the hole is whole: the mark is no longer needed. */
  clearHole(): void {
    this.hole = undefined;
  }

  /**
   * Where the newest stretch that does not follow on from the one before it begins (a mute leaves one: its units never reach the
   * buffer), or `undefined` when the buffer is one unbroken stretch.
   */
  lastGap(): number | undefined {
    const last = this.placed.at(-1);
    return last === undefined || last.at <= 0 ? undefined : last.at;
  }

  /** A copy of `[from, to)`. */
  slice(from: number, to: number = this.used): Float32Array {
    return this.data.slice(Math.max(0, from), Math.min(this.used, to));
  }

  /** Forgets everything before `index`; every offset the caller kept moves down by the same amount. */
  dropBefore(index: number): number {
    const cut = Math.max(0, Math.min(this.used, index));
    this.data.copyWithin(0, cut, this.used);
    this.used -= cut;
    if (this.hole !== undefined) this.hole = this.hole > cut ? this.hole - cut : undefined; // a cut that passes the hole forgets it
    // The stretch the cut lands in now starts at 0, at the unit of the first sample kept; those wholly before it are gone.
    const kept: Placed[] = [];
    for (const placed of this.placed) {
      const at = placed.at - cut;
      if (at > 0) kept.push({ at, unit: placed.unit });
      else kept.splice(0, kept.length, { at: 0, unit: placed.unit - at / UNIT_SAMPLES });
    }
    this.placed = kept;
    return cut;
  }
}
