/**
 * Derived clip sets for the browser runner:
 *   bun make-sets.ts noisy <cleanDir> <outDir>    every clip with speech-shaped noise at 10 dB SNR (engine-run's `snr-10`)
 *   bun make-sets.ts pauses <outDir>              one sentence said in two halves, the gap between them 0.8 / 1.2 / 1.6 / 2.4 s
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readPcm, wavOf } from '../voice-rig/clip.ts';
import { CONDITIONS } from './engine-run.ts';

const [kind, a, b] = process.argv.slice(2);
if (kind === 'noisy' && a !== undefined && b !== undefined) {
  await mkdir(b, { recursive: true });
  const refs = JSON.parse(await readFile(join(a, 'refs.json'), 'utf8')) as Record<string, string>;
  const noisy = CONDITIONS['snr-10'] as (audio: Float32Array) => Float32Array;
  for (const name of Object.keys(refs)) {
    const pcm = await readPcm(join(a, `${name}.wav`));
    const out = noisy(Float32Array.from(pcm, s => s / 32768));
    const back = Int16Array.from(out, s => Math.max(-32768, Math.min(32767, Math.round(s * 32768))));
    await writeFile(join(b, `${name}.wav`), wavOf(back.length / 16_000, [{ at: 0, pcm: back }]));
  }
  await writeFile(join(b, 'refs.json'), JSON.stringify(refs, null, 2));
  console.log(`noisy set: ${String(Object.keys(refs).length)} clips in ${b}`);
} else if (kind === 'pauses' && a !== undefined) {
  await mkdir(a, { recursive: true });
  const { startReplyOnly } = await import('./engines.ts');
  const reply = await startReplyOnly();
  const first = 'Our budget for dinner is';
  const second = 'thirty dollars for both of us, not each.';
  const one = await reply.speak(first);
  const two = await reply.speak(second);
  await reply.unload();
  const toPcm = (s: Float32Array): Int16Array =>
    Int16Array.from(s, x => Math.max(-32768, Math.min(32767, Math.round(x * 32767))));
  // Kokoro pads each line with its own quiet; the GAP below is measured between the loud parts, so that padding is trimmed first.
  const trim = (pcm: Int16Array): Int16Array => {
    let s = 0;
    let e = pcm.length;
    while (s < e && Math.abs(pcm[s] ?? 0) < 300) s += 1;
    while (e > s && Math.abs(pcm[e - 1] ?? 0) < 300) e -= 1;
    return pcm.slice(s, e);
  };
  const p1 = trim(toPcm(one.samples));
  const p2 = trim(toPcm(two.samples));
  const refs: Record<string, string> = {};
  for (const gap of [0.8, 1.2, 1.6, 2.4]) {
    const name = `gap-${gap.toFixed(1)}`;
    const end = 0.5 + p1.length / 16_000 + gap;
    await writeFile(
      join(a, `${name}.wav`),
      wavOf(end + p2.length / 16_000 + 0.5, [
        { at: 0.5, pcm: p1 },
        { at: end, pcm: p2 },
      ]),
    );
    refs[name] = `${first} ${second}`;
  }
  await writeFile(join(a, 'refs.json'), JSON.stringify(refs, null, 2));
  console.log(`pause set in ${a}`);
} else throw new Error('usage: bun make-sets.ts noisy <cleanDir> <outDir> | pauses <outDir>');
process.exit(0);
