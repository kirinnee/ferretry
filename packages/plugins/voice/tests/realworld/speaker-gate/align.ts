/**
 * Where the scenario's track sits in the stream: the rig plays the track into the operating system's loop, and the page's microphone
 * hears it some tens of milliseconds later, so the stream's unit `u` carries the track's unit `u - shift`. The shift is read from the
 * audio itself: the track's loudness per 40 ms unit against the loudness of the units the phone sent up, whichever shift they
 * agree best at. Pure.
 */

/** The shift (in units, `0..maxShift`) at which `uplink` best follows `track`, by correlation of loudness over the first `span` units. */
export function alignUnits(track: readonly number[], uplink: readonly number[], maxShift: number, span = 600): number {
  const length = Math.min(span, track.length);
  const level = (values: readonly number[], at: number): number => Math.log(1e-4 + (values[at] ?? 0));
  let best = { shift: 0, score: -Infinity };
  for (let shift = 0; shift <= maxShift; shift += 1) {
    let sumA = 0;
    let sumB = 0;
    let sumAA = 0;
    let sumBB = 0;
    let sumAB = 0;
    let n = 0;
    for (let unit = 0; unit < length; unit += 1) {
      const b = uplink[unit + shift];
      if (b === undefined) break;
      const a = level(track, unit);
      const c = level(uplink, unit + shift);
      sumA += a;
      sumB += c;
      sumAA += a * a;
      sumBB += c * c;
      sumAB += a * c;
      n += 1;
    }
    if (n < 50) continue;
    const covariance = sumAB - (sumA * sumB) / n;
    const varianceA = sumAA - (sumA * sumA) / n;
    const varianceB = sumBB - (sumB * sumB) / n;
    const score = varianceA <= 0 || varianceB <= 0 ? -Infinity : covariance / Math.sqrt(varianceA * varianceB);
    if (score > best.score) best = { shift, score };
  }
  return best.shift;
}

/** The loudness (RMS) of each 40 ms unit of `samples`. */
export function unitLoudness(samples: Float32Array, unitSamples = 640): number[] {
  const out: number[] = [];
  for (let at = 0; at + unitSamples <= samples.length; at += unitSamples) {
    let energy = 0;
    for (let index = at; index < at + unitSamples; index += 1) energy += (samples[index] as number) ** 2;
    out.push(Math.sqrt(energy / unitSamples));
  }
  return out;
}

/**
 * The shift (in units) at which the uplink best follows the track over units `from..to` of the track, tried from `low` to `high`.
 * One utterance on its own is aligned this way, so a global shift that is a little off (or flipped by a quiet stretch) does not
 * move the end of the speech the latency is measured from. Pure.
 */
export function alignSpan(
  track: readonly number[],
  uplink: readonly number[],
  from: number,
  to: number,
  low: number,
  high: number,
): number {
  const level = (values: readonly number[], at: number): number => Math.log(1e-4 + (values[at] ?? 0));
  let best = { shift: Math.round((low + high) / 2), score: -Infinity };
  for (let shift = Math.max(0, low); shift <= high; shift += 1) {
    let sumA = 0;
    let sumB = 0;
    let sumAA = 0;
    let sumBB = 0;
    let sumAB = 0;
    let n = 0;
    for (let unit = Math.max(0, from); unit < to; unit += 1) {
      if (uplink[unit + shift] === undefined || track[unit] === undefined) break;
      const a = level(track, unit);
      const c = level(uplink, unit + shift);
      sumA += a;
      sumB += c;
      sumAA += a * a;
      sumBB += c * c;
      sumAB += a * c;
      n += 1;
    }
    if (n < 10) continue;
    const covariance = sumAB - (sumA * sumB) / n;
    const varianceA = sumAA - (sumA * sumA) / n;
    const varianceB = sumBB - (sumB * sumB) / n;
    const score = varianceA <= 0 || varianceB <= 0 ? -Infinity : covariance / Math.sqrt(varianceA * varianceB);
    if (score > best.score) best = { shift, score };
  }
  return best.shift;
}
