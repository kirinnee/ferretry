// Realworld: loads the real Kokoro files (public, SHA-256 checked) and speaks 20 lines at four speeds through the real worker.
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import type { ReplyThread } from '../../daemon/lib/engine/ports.ts';
import { REPLY_FILES } from '../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../daemon/lib/reply/engine.ts';
import { DiskFiles, nativeFor, nativeHost } from './disk-files.ts';

/**
 * THE SPEED OF THE COMPUTER'S VOICE, WITH THE REAL MODEL (`replyVoice.speed`). For each speed: how long the sound is against 1.0
 * (the model divides its predicted sound lengths by the speed, so the length should be about 1/speed), the pitch (the median of
 * the voiced frames' fundamental frequency: it must stay, which a resample would not), and the time it took to make each line
 * against the length of its sound (the real-time factor; above 1.0 the sound would not be ready in time and would break up; the
 * bar for the top speed offered is the worst of the 20 lines at or under 0.7). The engine runs as the daemon runs it:
 * FY_REPLY_ENGINE=wasm measures the fallback, anything else the native engine.
 *
 * Runs only when asked: FY_REPLY_SPEED_REAL=1. FY_REPLY_VOICE_DIR names the folder the files are kept in.
 */
const ASKED = process.env.FY_REPLY_SPEED_REAL === '1';
const RATE = 16_000;
/** 1.0 is run first and last (`last` rows), so a drift of the server between them shows; `FY_REPLY_SPEEDS` names a shorter list for a dry run. */
const SPEEDS = (process.env.FY_REPLY_SPEEDS ?? '1,0.8,1.5,2,1').split(',').map(Number);
const LINE_COUNT = Number(process.env.FY_REPLY_LINES ?? '20');
const LINES = [
  'I found the bug, it was a missing await, and I have fixed it.',
  'The session cookie was written after the redirect, so the page never saw it.',
  'I moved the write before the redirect, and the tests pass now.',
  'Let me check the logs first and then look at the configuration file.',
  'The build failed because one of the imports pointed at a file that no longer exists.',
  'I ran the whole suite twice and both runs came back green.',
  'There are three places that read this value, and only one of them handles an empty string.',
  'Your pull request is open, and the checks are running now.',
  'I could not reproduce that on my side, so I added a test that fails the same way.',
  'The migration is safe to run, because it only adds a column and never rewrites a row.',
  'That file is generated, so I changed the template that makes it instead.',
  'Two of the older tests assumed the clock was fixed, so I gave them a fake one.',
  'The server answered with a four hundred, and the message said the token had expired.',
  'I have looked at every caller, and none of them depends on the old name.',
  'It will take about ten minutes, because the first run has to download the model.',
  'Nothing was deleted; I only moved the folder and left a note where it used to be.',
  'The slow part is the query on the main table, which scans every row on each request.',
  'I would keep the change small and do the larger cleanup in a separate pull request.',
  'Everything is back in place, and the service restarted without any errors.',
  'Would you like me to merge it now, or wait until you have looked at it?',
];

/** The fundamental frequency of the voiced 40 ms frames (autocorrelation, 70 to 400 Hz), their median, in Hz. */
function pitchHz(samples: Float32Array): number {
  const frame = Math.round(0.04 * RATE);
  const found: number[] = [];
  for (let at = 0; at + frame * 2 <= samples.length; at += frame) {
    let energy = 0;
    for (let i = 0; i < frame; i += 1) energy += (samples[at + i] ?? 0) ** 2;
    if (energy / frame < 1e-4) continue;
    let best = 0;
    let bestLag = 0;
    for (let lag = Math.round(RATE / 400); lag <= Math.round(RATE / 70); lag += 1) {
      let sum = 0;
      for (let i = 0; i < frame; i += 1) sum += (samples[at + i] ?? 0) * (samples[at + i + lag] ?? 0);
      if (sum > best) {
        best = sum;
        bestLag = lag;
      }
    }
    if (bestLag > 0 && best / energy > 0.5) found.push(RATE / bestLag);
  }
  found.sort((a, b) => a - b);
  return found[Math.floor(found.length / 2)] ?? 0;
}

describe.skipIf(!ASKED)('the speed of the computer’s voice, with the real model', () => {
  test('length follows 1/speed, pitch stays, and the time to make a line is measured at each speed', async () => {
    const log = { info: () => undefined, warn: () => undefined };
    let speed = 1;
    const engine = new ReplyVoiceEngine({
      native: nativeFor(process.env.FY_REPLY_ENGINE),
      http: { request: async (url, init) => await fetch(url, init) },
      files: new DiskFiles(process.env.FY_REPLY_VOICE_DIR ?? '/tmp/fy-reply-speed/reply'),
      clock: { after: () => () => undefined },
      machine: () => 'this box',
      start: () => nativeHost('reply') as ReplyThread,
      speed: () => speed,
      log,
      catalog: REPLY_FILES,
    });
    await engine.install();
    await engine.settled();
    const ready = await engine.view();
    expect(ready.state).toBe('ready');
    console.log('runtime', JSON.stringify(ready.runtime), 'self-test', JSON.stringify(ready.selfTest));
    // A warm-up line, so the first speed is not the one that pays for the start.
    await engine.speak(LINES[0] as string);
    const lengthAt1: number[] = [];
    const lines = LINES.slice(0, LINE_COUNT);
    const rows: Record<string, number | string>[] = [];
    for (const [turn, each] of SPEEDS.entries()) {
      speed = each;
      const load = readFileSync('/proc/loadavg', 'utf8').split(' ')[0] ?? '?';
      const lengths: number[] = [];
      const factors: number[] = [];
      const pitches: number[] = [];
      let loudest = 0;
      for (const [index, line] of lines.entries()) {
        const made = await engine.speak(line);
        const seconds = made.samples.length / RATE;
        lengths.push(seconds);
        factors.push(made.speakMs / 1000 / seconds);
        pitches.push(pitchHz(made.samples));
        for (const sample of made.samples) loudest = Math.max(loudest, Math.abs(sample));
        expect(made.samples.every(Number.isFinite)).toBe(true);
        if (each === 1 && turn === 0) lengthAt1[index] = seconds;
      }
      const ratios = lengths.map((seconds, index) => seconds / (lengthAt1[index] ?? Number.NaN));
      const sorted = (values: number[]) => [...values].sort((a, b) => a - b);
      const median = (values: number[]) => sorted(values)[Math.floor(values.length / 2)] ?? 0;
      rows.push({
        speed: each,
        order: turn === SPEEDS.length - 1 && each === 1 && turn > 0 ? 'last' : turn === 0 ? 'first' : 'middle',
        load1m: load,
        totalAudioS: Number(lengths.reduce((a, b) => a + b, 0).toFixed(1)),
        lengthVs1Median: Number(median(ratios).toFixed(3)),
        wantedRatio: Number((1 / each).toFixed(3)),
        pitchHzMedian: Number(median(pitches).toFixed(1)),
        rtfMedian: Number(median(factors).toFixed(3)),
        rtfWorstOf20: Number(Math.max(...factors).toFixed(3)),
        peak: Number(loudest.toFixed(3)),
      });
    }
    console.log('SPEED TABLE\n' + rows.map(row => JSON.stringify(row)).join('\n'));
    // The table above is what is judged. These only catch a speed that does nothing or a voice that is broken: a faster speed is
    // shorter than a slower one, its length is within 30 % of 1/speed (the model keeps its own pauses), its pitch within 15 % of 1.0's,
    // and nothing clips.
    const base = rows.find(row => row.speed === 1 && row.order === 'first');
    for (const row of rows) {
      expect(Math.abs((row.lengthVs1Median as number) / (row.wantedRatio as number) - 1)).toBeLessThan(0.3);
      expect(Math.abs((row.pitchHzMedian as number) / (base?.pitchHzMedian as number) - 1)).toBeLessThan(0.15);
      expect(row.peak as number).toBeLessThanOrEqual(1);
    }
    const at = (speed: number) => rows.find(row => row.speed === speed)?.totalAudioS as number | undefined;
    for (const [slow, fast] of [
      [0.8, 1],
      [1, 1.5],
      [1.5, 2],
    ] as const)
      if (at(slow) !== undefined && at(fast) !== undefined) expect(at(fast) as number).toBeLessThan(at(slow) as number);
    await engine.unload();
  }, 900_000);
});
