/**
 * A PERSON STOPS TO THINK INSIDE A SENTENCE: `bun halves.ts <setDir> <engineDir> <outFile> <fast|google|google-small> <roomWav>`. The cut lies in the widest gap between two
 * words of the sentence's middle (the fast engine's own word times, kept beside <outFile>), 1.5 s of quiet in it. One take as today, or each side alone. N: how many sentences.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DetectorEngine } from '../../../daemon/lib/engine/detector-engine.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { GOOGLE_MODEL, GOOGLE_SMALL_MODEL, googleTargetFor } from '../../../daemon/lib/google/catalog.ts';
import type { GoogleThread } from '../../../daemon/lib/google/turns.ts';
import { DiskFiles, nativeFor, nativeHost } from '../disk-files.ts';
import { readPcm } from '../voice-rig/clip.ts';
import { errorsOf } from './count.ts';
import { readSet } from './read.ts';

const [setDir, engineDir, outFile, which, noiseWav] = process.argv.slice(2) as [string, string, string, string, string];
const http = { request: async (url: string, init?: RequestInit) => await fetch(url, { redirect: 'manual', ...init }) };
const clock = { after: (delay: unknown, fn: () => void) => { const timer = setTimeout(fn, Number(delay)); return () => clearTimeout(timer); } } as never;
const log = { info: () => undefined, warn: (message: string, fields?: unknown) => console.log(message, JSON.stringify(fields ?? '')) };
const google = which !== 'fast';
const detector = new DetectorEngine({ clock, start: () => nativeHost('speech') as SpeechThread, log });
const engine = new SpeechEngine({
  http, clock, files: new DiskFiles(engineDir), detector, machine: () => 'measuring', native: nativeFor(undefined), start: () => nativeHost('speech') as SpeechThread,
  ...(google ? { google: { target: googleTargetFor(process.platform, process.arch), model: GOOGLE_MODEL, small: { model: GOOGLE_SMALL_MODEL }, platform: `${process.platform}-${process.arch}` }, choice: () => which, startGoogle: () => nativeHost('google') as GoogleThread } : {}),
  log,
} as never);
await engine.install(); await engine.settled();
const view = await engine.view();
if (view.state !== 'ready' || view.runtime?.kind !== (google ? 'google' : 'native')) throw new Error(`not what runs: ${JSON.stringify(view).slice(0, 500)}`);
const S = 16_000, EDGE = 0.3 * S;
/** On a full server the voice host may not answer in 20 s and is stopped: the same sound is asked again. */
async function hear(pcm: Float32Array): Promise<string> { for (let tries = 0; ; tries += 1) try { return await once(pcm); } catch (error) { console.log(`again: ${String(error).slice(0, 90)}`); if (tries === 5) throw error; await Bun.sleep(5_000); } }
async function once(pcm: Float32Array): Promise<string> {
  if (!google) return (await engine.transcribe(pcm)).text.trim();
  const turn = await engine.openTurn();
  for (let at = 0; at < pcm.length; at += 1600) await turn.push(pcm.slice(at, at + 1600));
  return (await turn.finish()).text.trim();
}

const glue = (...parts: Float32Array[]): Float32Array => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const still = (seconds: number): Float32Array => new Float32Array(Math.round(seconds * S));
const room = Float32Array.from(await readPcm(noiseWav), x => x / 32768), roomRms = Math.sqrt(room.reduce((n, x) => n + x * x, 0) / room.length); let at = 0;
const over = (x: Float32Array, noisy: boolean): Float32Array => (noisy ? x.map(y => y + ((room[at++ % room.length] as number) * 0.001) / roomRms) : x);
const has = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);
const join2 = (a: string, b: string): string => { if (!has(a)) return b; if (!has(b)) return a; const on = /^\p{Ll}/u.test(b); const left = on ? a.replace(/[.]$/u, '') : a; const open = !/[.?!]$/u.test(left); return `${left} ${open && !/^I(?:\s|')/u.test(b) ? b.replace(/^\p{Lu}/u, l => l.toLowerCase()) : b}`; };
const all = (await readSet(setDir)).filter(one => one.set === 'clean' && one.seconds > 2.5 && one.seconds < 14), some = all.filter((_, i) => i % Math.max(1, Math.floor(all.length / Number(process.env.N ?? '200'))) === 0);
const cutFile = join(outFile, '..', 'cuts.json'), cuts: Record<string, number> = (await Bun.file(cutFile).exists()) ? await Bun.file(cutFile).json() : {};
if (Object.keys(cuts).length === 0) {
  for (const one of all) { const x = Float32Array.from(await readPcm(join(setDir, `${one.id}.wav`)), y => y / 32768), words = (await engine.transcribe(x)).words ?? []; let best = -1, widest = -Infinity; words.forEach((w, k) => { const next = words[k + 1]; if (next === undefined || k + 1 < words.length * 0.3 || k + 1 > words.length * 0.7) return; const gap = next.startMs - w.lastMs; if (gap > widest) { widest = gap; best = Math.round(((w.lastMs + next.startMs) / 2000) * S); } }); if (best > 0) cuts[one.id] = best; }
  await writeFile(cutFile, JSON.stringify(cuts));
}
const runs: { id: string; noisy: boolean; said: string; whole: string; today: string; left: string; right: string; parts: string }[] = [], cures: Record<string, number> = {}; let empty = 0, asked = 0;
for (const noisy of [false, true]) for (const one of some) {
  const cut = cuts[one.id]; if (cut === undefined) continue;
  const x = Float32Array.from(await readPcm(join(setDir, `${one.id}.wav`)), y => y / 32768), a = x.slice(0, cut), b = x.slice(cut), m = still(0.3);
  const whole = await hear(over(glue(m, x, m), noisy)), today = await hear(over(glue(m, a, still(1.5), b, m), noisy)), left = await hear(over(glue(m, a, m), noisy)), right = await hear(over(glue(m, b, m), noisy));
  asked += 2;
  for (const [side, text, sound] of [['left', left, a], ['right', right, b]] as const) if (!has(text)) {
    empty += 1; const more: Record<string, string> = {};
    for (const [name, pad] of [['0.1', 0.1], ['0.6', 0.6], ['1.0', 1]] as const) more[name] = await hear(over(glue(still(pad), sound, still(pad)), noisy));
    more['behind 0.6'] = await hear(over(glue(m, sound, still(0.6)), noisy)); more['before 0.6'] = await hear(over(glue(still(0.6), sound, m), noisy)); more.louder = await hear(over(glue(m, sound, m), noisy).map(y => Math.max(-1, Math.min(1, y * 2)))); more.softer = await hear(over(glue(m, sound, m), noisy).map(y => y / 2)); more.today = today;
    for (const [name, got] of Object.entries(more)) if (has(got)) cures[name] = (cures[name] ?? 0) + 1;
    console.log(`EMPTY ${one.id} ${side} ${noisy ? 'room' : 'bare'} ${(sound.length / S).toFixed(1)} s: ${Object.entries(more).map(([k, v]) => `${k}="${v.slice(0, 50)}"`).join(' ')}`);
  }
  runs.push({ id: one.id, noisy, said: one.text, whole, today, left, right, parts: join2(left, right) });
}
await writeFile(outFile, JSON.stringify(runs));
const inner = (t: string): number => (t.trim().slice(0, -1).match(/[.?!]/gu) ?? []).length;
console.log(`HALVES ${which}: ${String(empty)} of ${String(asked)} halves without words; a second try has words: ${JSON.stringify(cures)}`);
for (const way of ['whole', 'today', 'parts'] as const) { const s = runs.map(r => errorsOf(r.said, r[way], true)), ref = s.reduce((n, y) => n + y.ref, 0), p = (f: 'sub' | 'del' | 'ins'): string => ((100 * s.reduce((n, y) => n + y[f], 0)) / ref).toFixed(1); console.log(`HALVES ${which} ${way}: ${String(runs.length)} sentences, right ${String(s.filter(y => y.wer === 0).length)}, missing ${p('del')} wrong ${p('sub')} added ${p('ins')} %, a third or more missing ${String(s.filter(y => y.del * 3 >= y.ref).length)}, stops inside ${String(runs.reduce((n, r) => n + inner(r[way]), 0))}`); }
process.exit(0);
