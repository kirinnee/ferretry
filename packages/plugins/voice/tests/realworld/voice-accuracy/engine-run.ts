/**
 * ENGINE ALONE: every clip, decoded whole by the real Parakeet engine, under each audio condition the browser->daemon path can
 * put on it. Prints a WER table (pooled over clips) and one line per clip per condition.
 *
 *   bun engine-run.ts <clipDir> [condition,...]
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UNIT_SAMPLES } from '../../../contract/index.ts';
import { resampler } from '../../../app/lib/stream/mic-source.ts';
import { openRealCodec } from '../../support/daemon/stream-codec.ts';
import { readPcm } from '../voice-rig/clip.ts';
import { startSpeechOnly } from './engines.ts';
import { pct, pooled, score, type Score } from './wer.ts';

type Audio = Float32Array;
const f32 = (pcm: Int16Array): Audio => Float32Array.from(pcm, sample => sample / 32768);
const i16 = (audio: Audio): Int16Array =>
  Int16Array.from(audio, sample => Math.max(-32768, Math.min(32767, Math.round(sample * 32768))));

/** A fixed pseudo-random source, so every run adds the same noise. */
function noise(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32 - 0.5;
  };
}

const rms = (audio: Audio): number => Math.sqrt(audio.reduce((sum, s) => sum + s * s, 0) / Math.max(1, audio.length));

/** Speech-shaped (low-passed, "pink-ish") noise at the given SNR against the clip's own loud part. */
function withNoise(audio: Audio, snrDb: number): Audio {
  const random = noise(7);
  const raw = new Float32Array(audio.length);
  let low = 0;
  for (let i = 0; i < raw.length; i += 1) {
    low = 0.95 * low + 0.05 * random() * 2;
    raw[i] = low + random() * 0.3;
  }
  const loud = audio.filter(sample => Math.abs(sample) > 0.01);
  const gain = rms(loud.length > 0 ? Float32Array.from(loud) : audio) / Math.max(1e-9, rms(raw)) / 10 ** (snrDb / 20);
  return audio.map((sample, i) => sample + (raw[i] ?? 0) * gain);
}

const scaled = (audio: Audio, db: number): Audio => audio.map(sample => sample * 10 ** (db / 20));

/** The Opus round trip of a class, frame by frame, as the uplink does it (the daemon's own libopus wrapper). */
function opus(audio: Audio, linkClass: 'clean' | 'a'): Audio {
  const codec = openRealCodec(linkClass);
  const pcm = i16(audio);
  const out = new Int16Array(Math.ceil(pcm.length / UNIT_SAMPLES) * UNIT_SAMPLES);
  for (let at = 0; at < pcm.length; at += UNIT_SAMPLES) {
    const frame = new Int16Array(UNIT_SAMPLES);
    frame.set(pcm.subarray(at, at + UNIT_SAMPLES));
    out.set(codec.decode(codec.encode(frame)), at);
  }
  codec.close();
  return f32(out);
}

/**
 * A 48 kHz capture with real energy above 8 kHz (the clip upsampled, plus a quiet hiss across the whole band, as a phone mic has),
 * brought to 16 kHz by the app's own `resampler` (linear, no low-pass: what runs when a browser does not honour 16 kHz), or by a
 * windowed-sinc low-pass first (what Chrome's own resampler does).
 */
function via48k(audio: Audio, filtered: boolean): Audio {
  const random = noise(11);
  const up = new Float32Array(audio.length * 3);
  for (let i = 0; i < up.length; i += 1) {
    const at = i / 3;
    const base = Math.floor(at);
    const a = audio[base] ?? 0;
    const b = audio[base + 1] ?? a;
    up[i] = a + (b - a) * (at - base) + random() * 0.02;
  }
  if (!filtered) {
    const run = resampler(48_000, 16_000);
    const parts: Float32Array[] = [];
    for (let at = 0; at < up.length; at += 2048) parts.push(run(up.subarray(at, at + 2048)));
    const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }
  const taps = 63;
  const cutoff = 7_200 / 48_000;
  const kernel = Array.from({ length: taps }, (_, n) => {
    const m = n - (taps - 1) / 2;
    const sinc = m === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * m) / (Math.PI * m);
    return sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * n) / (taps - 1)));
  });
  const out = new Float32Array(Math.floor(up.length / 3));
  for (let i = 0; i < out.length; i += 1) {
    let sum = 0;
    for (let k = 0; k < taps; k += 1) sum += (kernel[k] ?? 0) * (up[i * 3 + k - (taps - 1) / 2] ?? 0);
    out[i] = sum;
  }
  return out;
}

export const CONDITIONS: Record<string, (audio: Audio) => Audio> = {
  clean: audio => audio,
  'opus-32k': audio => opus(audio, 'clean'),
  'opus-16k': audio => opus(audio, 'a'),
  'resample-linear': audio => via48k(audio, false),
  'resample-sinc': audio => via48k(audio, true),
  'quiet-26db': audio => scaled(audio, -26),
  'snr-20': audio => withNoise(audio, 20),
  'snr-10': audio => withNoise(audio, 10),
  'snr-10+opus-16k': audio => opus(withNoise(audio, 10), 'a'),
  'snr-5': audio => withNoise(audio, 5),
};

if (import.meta.main) {
  const dir = process.argv[2];
  if (dir === undefined) throw new Error('usage: bun engine-run.ts <clipDir> [condition,...]');
  const only = process.argv[3]?.split(',') ?? Object.keys(CONDITIONS);
  const refs = JSON.parse(await readFile(join(dir, 'refs.json'), 'utf8')) as Record<string, string>;
  const engine = await startSpeechOnly();
  const table: string[] = ['| condition | pooled WER | per clip |', '| --- | --- | --- |'];
  const results: Record<string, Record<string, { text: string; score: Score }>> = {};
  try {
    for (const condition of only) {
      const make = CONDITIONS[condition];
      if (make === undefined) throw new Error(`unknown condition ${condition}`);
      const scores: Score[] = [];
      results[condition] = {};
      for (const [name, reference] of Object.entries(refs)) {
        const audio = make(f32(await readPcm(join(dir, `${name}.wav`))));
        const heard = await engine.transcribe(audio);
        const s = score(reference, heard.text);
        scores.push(s);
        (results[condition] as Record<string, unknown>)[name] = { text: heard.text, score: s };
        if (s.wer > 0) console.log(`  [${condition}] ${name} ${pct(s.wer)}: "${heard.text}"`);
      }
      const per = Object.entries(results[condition] ?? {})
        .map(([name, r]) => `${name} ${pct(r.score.wer)}`)
        .join(', ');
      table.push(`| ${condition} | ${pct(pooled(scores))} | ${per} |`);
      console.log(`${condition}: ${pct(pooled(scores))}`);
    }
  } finally {
    await engine.unload();
  }
  console.log(`\n${table.join('\n')}`);
  await Bun.write(join(dir, 'engine-results.json'), JSON.stringify(results, null, 2));
  process.exit(0);
}
