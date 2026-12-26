/**
 * THE NOISE PAUSE, MEASURED. A reply pauses when the page's barge-in detector hears 300 ms of "loud" (`app/lib/voice-mode/barge-in.ts`:
 * RMS 0.02 and 3x the room). Two rules are run on the SAME clips:
 *
 *   A  today's loudness rule: the shipped `createBargeInDetector`, fed 40 ms units, armed.
 *   B  "pause only when the machine's own voice detector says speech began": the real engine's `detectSpeech` (Silero), asked every
 *      200 ms tick (`TICK_MS`) on what has arrived, as the stream's `listen` asks it. The answer reaches the phone when the detect call
 *      returns (measured on this engine); a tick that comes while a call is still running is skipped. Uplink and downlink are NOT in it.
 *
 * Output: false pauses per minute for each noise kind at three loudnesses, and time to pause for speech (median, p90, misses).
 * Manual, never in CI: it needs the speech engine files and the clip folder (`prepare.sh`). Run: see README.md.
 *   FY_NOISE_CLIPS=<folder> FY_VOICE_ENGINE_DIR=<copy of the speech engine folder> FY_NATIVE_LD=<folder with libstdc++.so.6> \
 *   [FY_STT_ENGINE=wasm] [FY_NOISE_OUT=<folder>] bun packages/plugins/voice/tests/realworld/voice-noise-pause/run.ts
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { createBargeInDetector } from '../../../app/lib/voice-mode/barge-in.ts';
import { TICK_MS, UNIT_MS, UNIT_SAMPLES } from '../../../contract/index.ts';
import { DiskFiles, nativeFor, nativeHost } from '../disk-files.ts';

const RATE = 16_000;
const LEVELS = [0.03, 0.08, 0.2] as const;
/** The person's own turn level for the noise table (RMS of the loudest half second), and the noises' offsets from it. */
const PERSON = 0.08;
const OFFSETS_DB = [6, 0, -6, -12, -18, -26] as const;
const dbOf = (ratio: number): number => 20 * Math.log10(ratio);
const clipsDir = process.env.FY_NOISE_CLIPS ?? '';
const outDir = process.env.FY_NOISE_OUT ?? '/tmp/voice-noise-pause';
if (!existsSync(join(clipsDir, 'noise'))) throw new Error(`FY_NOISE_CLIPS=${clipsDir} has no noise/: run prepare.sh`);

const afterClock = {
  after: (delay: unknown, fn: () => void) => ({ cancel: () => clearTimeout(setTimeout(fn, delay as number)) }),
};
const real = {
  after: (delay: number, fn: () => void) => {
    const timer = setTimeout(fn, delay);
    return () => clearTimeout(timer);
  },
};

// ─── small pure helpers ───────────────────────────────────────────────────────────────────────────────────────
let seed = 12345;
const random = (): number => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const gauss = (): number => Math.sqrt(-2 * Math.log(random() + 1e-12)) * Math.cos(2 * Math.PI * random());
const unitRms = (x: Float32Array): number[] => {
  const out: number[] = [];
  for (let at = 0; at + UNIT_SAMPLES <= x.length; at += UNIT_SAMPLES) {
    let e = 0;
    for (let i = at; i < at + UNIT_SAMPLES; i += 1) e += (x[i] as number) ** 2;
    out.push(Math.sqrt(e / UNIT_SAMPLES));
  }
  return out;
};
/** "How loud is this clip": the mean of its five loudest 40 ms units (200 ms of its loudest part, the gate's own measure). */
const levelOf = (x: Float32Array): number => {
  const top = unitRms(x)
    .sort((a, b) => b - a)
    .slice(0, 5);
  return top.reduce((a, b) => a + b, 0) / Math.max(1, top.length);
};
const scaled = (x: Float32Array, level: number): Float32Array => {
  const k = level / Math.max(1e-9, levelOf(x));
  return x.map(v => Math.max(-1, Math.min(1, v * k)));
};
const hiss = (ms: number): Float32Array =>
  Float32Array.from({ length: Math.round((ms * RATE) / 1000) }, () => 0.003 * gauss());
const concat = (parts: readonly Float32Array[]): Float32Array => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const withRoom = (x: Float32Array): Float32Array => {
  const room = hiss((x.length / RATE) * 1000);
  return x.map((v, i) => v + (room[i] as number));
};
const quantile = (xs: readonly number[], q: number): number | undefined => {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
const readF32 = (file: string): Float32Array => {
  const b = readFileSync(file);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
const filesOf = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter(f => f.endsWith('.f32'))
        .sort()
        .map(f => join(dir, f))
    : [];

// ─── made-up (declared as such) noises: ESC-50 has no fan and no music ────────────────────────────────────────────
const synthetic = (kind: 'fan' | 'music'): Float32Array[] => {
  const clips: Float32Array[] = [];
  for (let c = 0; c < 12; c += 1) {
    const n = 5 * RATE;
    const x = new Float32Array(n);
    if (kind === 'fan') {
      // a steady low rumble plus blade hiss: brown-ish noise and a faint 110 Hz hum
      let b = 0;
      for (let i = 0; i < n; i += 1) {
        b = 0.98 * b + 0.02 * gauss();
        x[i] = b * 3 + 0.15 * gauss() + 0.1 * Math.sin((2 * Math.PI * 110 * i) / RATE);
      }
    } else {
      // a slow chord pad: three notes of a changing triad with soft attacks
      const roots = [220, 247, 196, 262];
      const root = roots[c % roots.length] as number;
      for (let i = 0; i < n; i += 1) {
        const t = i / RATE;
        const env = 0.5 - 0.5 * Math.cos((2 * Math.PI * (t % 2.5)) / 2.5);
        x[i] =
          (env *
            (Math.sin(2 * Math.PI * root * t) +
              0.7 * Math.sin(2 * Math.PI * root * 1.25 * t) +
              0.6 * Math.sin(2 * Math.PI * root * 1.5 * t))) /
          3;
      }
    }
    clips.push(x);
  }
  return clips;
};

// ─── the engine ───────────────────────────────────────────────────────────────────────────────────────────────
const speech = new SpeechEngine({
  http: { request: async url => await fetch(url, { redirect: 'manual' }) },
  files: new DiskFiles(process.env.FY_VOICE_ENGINE_DIR ?? '/tmp/claude-1000/vc-native-bench/real/speech'),
  native: nativeFor(process.env.FY_STT_ENGINE),
  clock: { after: (delay: unknown, fn: () => void) => real.after(delay as number, fn) } as never,
  machine: () => 'noise-pause rig',
  start: () => nativeHost('speech') as SpeechThread,
  log: { info: () => undefined, warn: () => undefined },
});
void afterClock;
await speech.install();
await speech.settled();
const view = await speech.view();
if (view.state !== 'ready') throw new Error(`the speech engine is not ready: ${JSON.stringify(view)}`);
await speech.warm();
const engineKind = process.env.FY_STT_ENGINE === 'wasm' ? 'wasm (slow engine)' : 'native (fast engine)';

// ─── the two rules ────────────────────────────────────────────────────────────────────────────────────────────
const int16 = (x: Float32Array): Int16Array =>
  Int16Array.from(x, v => Math.round(Math.max(-1, Math.min(1, v)) * 32767));

/** Rule A: times (ms from the start) at which the shipped detector fires on this audio while a reply plays. */
const ruleA = (x: Float32Array): number[] => {
  const d = createBargeInDetector();
  const pcm = int16(x);
  const fires: number[] = [];
  for (let at = 0, unit = 0; at + UNIT_SAMPLES <= pcm.length; at += UNIT_SAMPLES, unit += 1)
    if (d.push(pcm.subarray(at, at + UNIT_SAMPLES), true)) fires.push((unit + 1) * UNIT_MS);
  return fires;
};

interface RuleB {
  readonly arrivals: number[];
  readonly detectMs: number[];
}
const IDLE_KEEP = Math.round(1.5 * RATE);
/**
 * Rule B on a virtual clock: every TICK_MS (after a random phase) the stream looks at what has arrived; if no look is still running it
 * asks the engine for spans; a look that finds a span is "speech began", and arrives when the call returned. What follows is ignored for a
 * second (one pause is one episode), then the buffer starts afresh.
 */
const ruleB = async (x: Float32Array, phaseMs: number): Promise<RuleB> => {
  const totalMs = (x.length / RATE) * 1000;
  const arrivals: number[] = [];
  const detectMs: number[] = [];
  let start = 0;
  let ignoreUntil = 0;
  let t = phaseMs;
  while (t <= totalMs) {
    const end = Math.min(x.length, Math.floor((t * RATE) / 1000));
    if (t < ignoreUntil) {
      start = end;
      t += TICK_MS;
      continue;
    }
    if (end - start < RATE / 4) {
      t += TICK_MS;
      continue;
    }
    const began = performance.now();
    const spans = await speech.detectSpeech(x.subarray(start, end));
    const took = performance.now() - began;
    detectMs.push(took);
    const arrival = t + took;
    if (spans.length > 0) {
      arrivals.push(arrival);
      ignoreUntil = arrival + 1000;
      start = end;
    } else start = Math.max(start, end - IDLE_KEEP);
    // the next tick after this call returned (ticks that came meanwhile were skipped)
    t += TICK_MS * Math.max(1, Math.ceil(took / TICK_MS));
  }
  return { arrivals, detectMs };
};

const episodes = (times: readonly number[], gapMs = 1000): number => {
  let n = 0;
  let last = -Infinity;
  for (const t of times) {
    if (t - last >= gapMs) n += 1;
    last = t;
  }
  return n;
};

// ─── noise ────────────────────────────────────────────────────────────────────────────────────────────────────
const noiseKinds: { readonly name: string; readonly clips: Float32Array[]; readonly source: string }[] = [];
for (const kind of readdirSync(join(clipsDir, 'noise')).sort())
  noiseKinds.push({
    name: kind,
    clips: filesOf(join(clipsDir, 'noise', kind)).map(readF32),
    source: 'ESC-50 recording',
  });
for (const kind of ['fan', 'music'] as const)
  noiseKinds.push({ name: kind, clips: synthetic(kind), source: 'made up' });
// Speech-like sound without words: a voice played BACKWARDS (the voice detector and the engine hear words in it).
const voiceFiles = filesOf(join(clipsDir, 'speech'));
const voiceClips = voiceFiles.map(readF32);
noiseKinds.push({
  name: 'voice backwards',
  clips: voiceClips.slice(0, 12).map(v => Float32Array.from(v.subarray(0, 5 * RATE)).reverse()),
  source: 'LibriSpeech reversed',
});

const noiseRows: string[] = [];
const noiseJson: unknown[] = [];
for (const kind of noiseKinds) {
  for (const offset of OFFSETS_DB) {
    const level = PERSON * 10 ** (offset / 20);
    const line = withRoom(concat(kind.clips.map(c => scaled(c, level))));
    const minutes = line.length / RATE / 60;
    const a = episodes(ruleA(line));
    const b = await ruleB(line, 90);
    const bEpisodes = b.arrivals.length;
    const row = {
      kind: kind.name,
      source: kind.source,
      level,
      minutes: Number(minutes.toFixed(2)),
      loudnessPerMin: Number((a / minutes).toFixed(1)),
      detectorPerMin: Number((bEpisodes / minutes).toFixed(1)),
    };
    noiseJson.push(row);
    noiseRows.push(
      `| ${kind.name} (${kind.source}) | ${offset > 0 ? '+' : ''}${offset} dB (${level.toFixed(3)}) | ${row.minutes} | ${row.loudnessPerMin} | ${row.detectorPerMin} |`,
    );
    process.stderr.write(`noise ${kind.name} ${offset} dB: A ${row.loudnessPerMin}/min, B ${row.detectorPerMin}/min\n`);
  }
}

// ─── speech ───────────────────────────────────────────────────────────────────────────────────────────────────
const voices = voiceClips.slice(0, 40);
// How far the person's own turns differ from each other: each utterance's level against the median of the same speaker's.
const bySpeaker = new Map<string, number[]>();
voiceFiles.forEach((file, index) => {
  const speaker = (file.split('/').pop() ?? '').split('-')[0] ?? '';
  bySpeaker.set(speaker, [...(bySpeaker.get(speaker) ?? []), levelOf(voiceClips[index] as Float32Array)]);
});
const spread: number[] = [];
const softest: number[] = [];
for (const levels of bySpeaker.values()) {
  if (levels.length < 4) continue;
  const median = quantile(levels, 0.5) as number;
  const own = levels.map(l => dbOf(l / median));
  spread.push(...own);
  softest.push(Math.min(...own));
}
const GAPS_DB = [6, 9, 12, 15, 18, 26] as const;
const spreadRows = GAPS_DB.map(
  g => `| ${g} dB | ${((spread.filter(d => d < -g).length / Math.max(1, spread.length)) * 100).toFixed(1)} % |`,
);
const spreadLine = `${spread.length} turns of ${softest.length} speakers (4 or more turns each); against the median turn of the same speaker: p5 ${(quantile(spread, 0.05) ?? 0).toFixed(1)} dB, softest of each speaker: median ${(quantile(softest, 0.5) ?? 0).toFixed(1)} dB, worst ${Math.min(...softest).toFixed(1)} dB`;
const onsetMsOf = (x: Float32Array, level: number): number => {
  const u = unitRms(x);
  const first = u.findIndex(v => v >= 0.25 * level);
  return first < 0 ? 0 : first * UNIT_MS;
};
const speechRows: string[] = [];
const speechJson: unknown[] = [];
for (const level of LEVELS) {
  const aTimes: number[] = [];
  const bTimes: number[] = [];
  let aMiss = 0;
  let bMiss = 0;
  const detects: number[] = [];
  for (const voice of voices) {
    const cut = voice.subarray(0, Math.min(voice.length, 5 * RATE));
    const body = scaled(cut, level);
    const lead = 1000;
    const line = withRoom(concat([hiss(lead), body, hiss(1500)]));
    const onset = lead + onsetMsOf(body, level);
    const a = ruleA(line).find(t => t >= onset);
    if (a === undefined) aMiss += 1;
    else aTimes.push(a - onset);
    const b = await ruleB(line, Math.floor(random() * TICK_MS));
    detects.push(...b.detectMs);
    const arrival = b.arrivals.find(t => t >= onset - 300);
    if (arrival === undefined) bMiss += 1;
    else bTimes.push(arrival - onset);
  }
  const f = (xs: readonly number[], q: number): string => {
    const v = quantile(xs, q);
    return v === undefined ? 'n/a' : String(Math.round(v));
  };
  const row = {
    level,
    voices: voices.length,
    loudness: { median: f(aTimes, 0.5), p90: f(aTimes, 0.9), missed: aMiss },
    detector: { median: f(bTimes, 0.5), p90: f(bTimes, 0.9), missed: bMiss },
    detectCallMs: { median: f(detects, 0.5), p90: f(detects, 0.9) },
  };
  speechJson.push(row);
  speechRows.push(
    `| ${level} | ${row.voices} | ${row.loudness.median} / ${row.loudness.p90} (${aMiss} missed) | ${row.detector.median} / ${row.detector.p90} (${bMiss} missed) | ${row.detectCallMs.median} / ${row.detectCallMs.p90} |`,
  );
  process.stderr.write(
    `speech ${level}: A ${row.loudness.median}/${row.loudness.p90}, B ${row.detector.median}/${row.detector.p90}\n`,
  );
}

const md = [
  `# Noise pause: two rules on the same clips (engine: ${engineKind}, tick ${TICK_MS} ms)`,
  '',
  '## False pauses per minute (one pause = one episode, fires closer than 1 s count once)',
  `Loudness is the RMS of the loudest 200 ms; the person's own turn is ${PERSON}. "Against the person" is how much louder (+) or softer (-) the noise is.`,
  '| noise | against the person | minutes | A: loudness rule | B: voice detector |',
  '| --- | --- | --- | --- | --- |',
  ...noiseRows,
  '',
  "## How far the person's own turns differ (is there a gap at which nothing of the person is lost?)",
  spreadLine,
  '',
  "| a turn this much softer than the speaker's median turn | share of the person's own turns that are softer |",
  '| --- | --- |',
  ...spreadRows,
  '',
  '## Time to pause for speech, ms from the first sound of the voice (median / p90)',
  '| loudness of the voice (RMS) | voices | A: loudness rule | B: voice detector (+ tick, + detect call; no link) | detect call ms (median / p90) |',
  '| --- | --- | --- | --- | --- |',
  ...speechRows,
  '',
].join('\n');
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `results-${process.env.FY_STT_ENGINE === 'wasm' ? 'wasm' : 'native'}.md`), md);
writeFileSync(
  join(outDir, `results-${process.env.FY_STT_ENGINE === 'wasm' ? 'wasm' : 'native'}.json`),
  JSON.stringify({ engineKind, noise: noiseJson, speech: speechJson }, null, 2),
);
process.stdout.write(md);
await speech.unload();
process.exit(0);
