/** Vector sums for voiceprints. Pure: nothing here holds state or reads a clock. */

export interface Weighted {
  readonly vector: Float32Array;
  /** Seconds the vector stands for. */
  readonly weight: number;
}

function dot(a: Float32Array, b: Float32Array): number {
  const length = Math.min(a.length, b.length);
  let sum = 0;
  for (let index = 0; index < length; index += 1) sum += (a[index] ?? 0) * (b[index] ?? 0);
  return sum;
}

/** A unit-length copy; the zero vector (and a non-finite one) stays zero, so it scores 0 against everything. */
export function normalised(vector: Float32Array): Float32Array {
  const norm = Math.sqrt(dot(vector, vector));
  const out = new Float32Array(vector.length);
  if (!(norm > 0) || !Number.isFinite(norm)) return out;
  for (let index = 0; index < vector.length; index += 1) out[index] = (vector[index] ?? 0) / norm;
  return out;
}

/** Cosine similarity; 0 when either is empty or zero. */
export function cosine(a: Float32Array, b: Float32Array): number {
  const norm = Math.sqrt(dot(a, a) * dot(b, b));
  return norm > 0 && Number.isFinite(norm) ? dot(a, b) / norm : 0;
}

/** The duration-weighted mean of the parts, re-normalised; `undefined` when nothing has weight. */
export function weightedMean(parts: readonly Weighted[]): Float32Array | undefined {
  const first = parts.find(part => part.weight > 0 && part.vector.length > 0);
  if (first === undefined) return undefined;
  const sum = new Float32Array(first.vector.length);
  for (const part of parts) {
    if (!(part.weight > 0)) continue;
    for (let index = 0; index < sum.length; index += 1)
      sum[index] = (sum[index] ?? 0) + (part.vector[index] ?? 0) * part.weight;
  }
  const unit = normalised(sum);
  return unit.some(value => value !== 0) ? unit : undefined;
}

/** The middle value (the mean of the two middle ones for an even count); `undefined` for none. */
export function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}
