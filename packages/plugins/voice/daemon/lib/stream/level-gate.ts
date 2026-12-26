import { UNIT_SAMPLES } from '../../../contract/index.ts';

/**
 * THE LEVEL GATE (lori's order 2026-12-26, measured in `tests/realworld/voice-noise-pause`): sound far softer than the person's own turns
 * neither stops the answer nor becomes a message. It judges NO voice: it only compares loudness. The loudness of a turn is the mean of its
 * five loudest 40 ms units (its loudest fifth of a second, so a short word is not made softer by the quiet before it); the reference is the median of the last {@link HISTORY} turns this call sent.
 * With none sent yet there is no limit, so the person's first words are never lost. Pure and total; logs nothing.
 */

/** How much softer than the person's median turn a turn may be before it is "too quiet" (dB). */
export const LEVEL_GATE_DB = 15;
/** How many sent turns the reference is the median of. */
export const HISTORY = 5;
/** Units that make "the loudest moment": 200 ms, so "No" or "Stop" (4 or 5 loud units) counts as loud as the sentence around it. */
const LOUDEST_UNITS = 5;
/** Quiet turns remembered for a claim. */
const KEPT = 8;

/** The loudest moment of `samples` (RMS of 40 ms units, mean of the five loudest); 0 for no sound. */
export function loudestMoment(samples: Float32Array): number {
  const units: number[] = [];
  for (let at = 0; at + UNIT_SAMPLES <= samples.length; at += UNIT_SAMPLES) {
    let energy = 0;
    for (let index = at; index < at + UNIT_SAMPLES; index += 1) energy += (samples[index] as number) ** 2;
    units.push(Math.sqrt(energy / UNIT_SAMPLES));
  }
  if (units.length === 0) return 0;
  const top = units.sort((a, b) => b - a).slice(0, LOUDEST_UNITS);
  const level = top.reduce((sum, unit) => sum + unit, 0) / top.length;
  return Number.isFinite(level) ? level : 0;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
};

export class LevelGate {
  private sent: number[] = [];
  private readonly held = new Map<number, number>();

  /** The level under which a turn is too quiet; `undefined` while this call has sent nothing. */
  limit(): number | undefined {
    return this.sent.length === 0 ? undefined : median(this.sent) * 10 ** (-LEVEL_GATE_DB / 20);
  }

  /** Whether a turn this loud is far softer than the person's own. */
  quiet(level: number): boolean {
    const limit = this.limit();
    return limit !== undefined && level < limit;
  }

  /** How many dB under the person's median this level is (positive: softer); `undefined` with no reference. */
  softerBy(level: number): number | undefined {
    if (this.sent.length === 0 || level <= 0) return undefined;
    return 20 * Math.log10(median(this.sent) / level);
  }

  /** A turn went on to be sent: it is one of the person's now. */
  pass(level: number): void {
    this.sent = [...this.sent, level].slice(-HISTORY);
  }

  /** A turn held back as too quiet, remembered for "That was me". */
  keep(turn: number, level: number): void {
    this.held.set(turn, level);
    if (this.held.size > KEPT) this.held.delete(this.held.keys().next().value as number);
  }

  /** The person tapped "That was me" and it went: that turn counts as one of theirs. */
  counted(turn: number): void {
    const level = this.held.get(turn);
    if (level === undefined) return;
    this.held.delete(turn);
    this.pass(level);
  }
}
