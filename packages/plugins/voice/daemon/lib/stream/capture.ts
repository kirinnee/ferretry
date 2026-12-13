import { UNIT_MS } from '../../../contract/index.ts';

/**
 * WHEN THE PHONE CAPTURED ITS SOUND, on the stream clock (review 3358 fix2). The phone's microphone makes one 40 ms uplink unit
 * after another, without gaps, and sends every one in order (muted units are silence, still sent): unit `k` holds the sound the
 * phone captured from `k × 40 ms` to `(k + 1) × 40 ms` after its first. That numbering is the phone's own capture clock, and it
 * is what places speech in time, never when a unit happened to arrive or when the machine got round to looking at it.
 *
 * Tying that clock to the stream clock needs one fact: no unit can arrive before its sound was captured. So the earliest any unit
 * arrived, less its place in the capture, bounds where the capture began; a unit held up on the way (a stalled uplink, a busy
 * socket) only arrives later and never moves it. Where it errs, it places speech EARLIER than it was (by the least one-way delay),
 * which only ever makes speech look less like it was said over a reply: an answer is kept, never dropped, for it.
 */
export class CaptureClock {
  /** The stream-clock time the phone's capture began, as bounded by the units so far; `undefined` before the first. */
  private began: number | undefined;
  private arrived = 0;

  /** One uplink unit arrived now (in order): returns its index on the capture clock. */
  arrive(nowMs: number): number {
    const unit = this.arrived;
    this.arrived += 1;
    const bound = nowMs - (unit + 1) * UNIT_MS;
    this.began = this.began === undefined ? bound : Math.min(this.began, bound);
    return unit;
  }

  /** The stream-clock time the sound at `unit` (fractional: a sample inside it) was captured; `undefined` before any unit. */
  at(unit: number): number | undefined {
    return this.began === undefined ? undefined : this.began + unit * UNIT_MS;
  }
}
