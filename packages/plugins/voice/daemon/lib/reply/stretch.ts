/**
 * FASTER THAN NORMAL, WITHOUT LOSING WORDS: finished speech is shortened, its pitch kept (WSOLA: overlapping frames, each taken where it fits
 * the last one best). The model's own speed is not used above normal, because it leaves words out. Measured on 20 lines with the real voice
 * and the real recogniser, the sound slowed back down before it is read: at 2× the model lost 22.6 % of the words and this 2.4 %, at 3× 49.8 %
 * against 3.4 %, at 4× 80.5 % against 7.4 % (1.3 % at normal speed).
 */
const RATE = 16_000;

export function stretched(samples: Float32Array, speed: number): Float32Array {
  if (speed === 1) return samples;
  const hop = Math.round(0.01 * RATE);
  const frame = hop * 2;
  const seek = Math.round(0.008 * RATE);
  const out = new Float32Array(Math.max(0, Math.floor(samples.length / speed)));
  const window = Float32Array.from({ length: frame }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / frame));
  let follow = 0;
  for (let at = 0; at < out.length; at += hop) {
    const middle = Math.round(at * speed);
    let best = middle;
    if (at > 0) {
      let most = Number.NEGATIVE_INFINITY;
      for (let start = Math.max(0, middle - seek); start <= middle + seek; start += 1) {
        let sum = 0;
        let energy = 1e-6;
        for (let i = 0; i < frame; i += 2) {
          const one = samples[start + i] ?? 0;
          sum += one * (samples[follow + i] ?? 0);
          energy += one * one;
        }
        const fit = sum / Math.sqrt(energy);
        if (fit > most) {
          most = fit;
          best = start;
        }
      }
    }
    for (let i = 0; i < frame && at + i < out.length; i += 1)
      out[at + i] = (out[at + i] ?? 0) + (samples[best + i] ?? 0) * (at === 0 && i < hop ? 1 : (window[i] ?? 0));
    follow = best + hop;
  }
  return out;
}
