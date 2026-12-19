/** Small pure statistics for the gate's tables. */

export const percentile = (values: readonly number[], share: number): number => {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1));
  return sorted[at] as number;
};

export const median = (values: readonly number[]): number => percentile(values, 0.5);

export interface Spread {
  readonly n: number;
  readonly min: number;
  readonly p5: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
}

export const spread = (values: readonly number[]): Spread => ({
  n: values.length,
  min: values.length === 0 ? Number.NaN : Math.min(...values),
  p5: percentile(values, 0.05),
  p50: median(values),
  p95: percentile(values, 0.95),
  max: values.length === 0 ? Number.NaN : Math.max(...values),
});

/** Share of `values` strictly below `threshold`. */
export const shareBelow = (values: readonly number[], threshold: number): number =>
  values.length === 0 ? Number.NaN : values.filter(value => value < threshold).length / values.length;

/** Share of `values` at or above `threshold`. */
export const shareAtOrAbove = (values: readonly number[], threshold: number): number =>
  values.length === 0 ? Number.NaN : values.filter(value => value >= threshold).length / values.length;

/** The equal error rate of two score sets (owner scores should be high, impostor scores low) and the threshold that gives it. */
export function equalErrorRate(
  owner: readonly number[],
  impostor: readonly number[],
): { eer: number; threshold: number } {
  if (owner.length === 0 || impostor.length === 0) return { eer: Number.NaN, threshold: Number.NaN };
  const candidates = [...new Set([...owner, ...impostor])].sort((a, b) => a - b);
  let best = { eer: 1, threshold: Number.NaN, gap: Infinity };
  for (const threshold of candidates) {
    const frr = shareBelow(owner, threshold);
    const far = shareAtOrAbove(impostor, threshold);
    const gap = Math.abs(frr - far);
    if (gap < best.gap) best = { eer: (frr + far) / 2, threshold, gap };
  }
  return { eer: best.eer, threshold: best.threshold };
}

/**
 * The lowest threshold whose false-accept share on `impostor` is at most `maxFar`, and what it costs the owner (false reject).
 * `undefined` when no threshold reaches it.
 */
export function thresholdForFar(
  owner: readonly number[],
  impostor: readonly number[],
  maxFar: number,
): { threshold: number; frr: number; far: number } | undefined {
  const candidates = [...new Set(impostor)].sort((a, b) => a - b);
  for (const threshold of candidates.map(value => value + 1e-9)) {
    const far = shareAtOrAbove(impostor, threshold);
    if (far <= maxFar) return { threshold, frr: shareBelow(owner, threshold), far };
  }
  return undefined;
}

export const pct = (share: number, digits = 1): string =>
  Number.isNaN(share) ? 'n/a' : `${(share * 100).toFixed(digits)}%`;
export const fixed = (value: number, digits = 3): string => (Number.isNaN(value) ? 'n/a' : value.toFixed(digits));
