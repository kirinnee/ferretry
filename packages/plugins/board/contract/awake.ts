/** One time in which nobody looked: the computer slept, or Ferretry did not run. */
export interface Asleep {
  readonly from: string;
  readonly to: string;
}

const instant = (at: string, otherwise: number): number => {
  const read = Date.parse(at);
  return Number.isFinite(read) ? read : otherwise;
};

/** How much of the time between two instants was looked at, in milliseconds. */
export const awakeMs = (fromMs: number, toMs: number, asleep: readonly Asleep[]): number =>
  asleep.reduce((left, gap) => {
    const from = Math.max(fromMs, instant(gap.from, toMs));
    const to = Math.min(toMs, instant(gap.to, fromMs));
    return left - Math.max(0, to - from);
  }, toMs - fromMs);
