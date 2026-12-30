/** `bun sounds-two.ts <setDir> <noiseWav> <outDir>`: a quiet INSIDE a sentence (f: 1.5 s, g: 3 s) and two short words with 1.5 s (h) and 2.5 s (i) between them. */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readPcm, wavOf } from '../voice-rig/clip.ts';
import { readSet, type Clip } from './read.ts';
const [setDir, noiseWav, outDir] = process.argv.slice(2) as [string, string, string];
const S = 16_000, room = Float32Array.from(await readPcm(noiseWav), x => x / 32768), roomRms = Math.sqrt(room.reduce((n, x) => n + x * x, 0) / room.length);
const clips = await readSet(setDir), load = async (id: string): Promise<Float32Array> => Float32Array.from(await readPcm(join(setDir, `${id}.wav`)), x => x / 32768);
await mkdir(outDir, { recursive: true });
const takes: { id: string; kind: string; parts: string[]; sound: Float32Array }[] = [];
const glue = (a: Float32Array, quiet: number, b: Float32Array): Float32Array => { const out = new Float32Array(Math.round((0.5 + quiet + 0.5) * S) + a.length + b.length); out.set(a, S / 2); out.set(b, S / 2 + a.length + Math.round(quiet * S)); return out; };
/** The quietest 100 ms in the middle third: between two words, mostly. */
function middle(x: Float32Array): number { let best = 0, least = Infinity; for (let at = Math.floor(x.length / 3); at < (2 * x.length) / 3; at += 160) { let n = 0; for (let i = at; i < at + 1600; i += 1) n += (x[i] ?? 0) ** 2; if (n < least) { least = n; best = at + 800; } } return best; }
const clean = clips.filter(one => one.set === 'clean' && one.seconds > 4 && one.seconds < 9), some = clean.filter((_, i) => i % Math.max(1, Math.floor(clean.length / 30)) === 0).slice(0, 30);
for (const one of some) { const x = await load(one.id), cut = middle(x); for (const [kind, quiet] of [['f', 1.5], ['g', 3]] as const) takes.push({ id: `${kind}-${one.id}`, kind, parts: [one.text], sound: glue(x.slice(0, cut), quiet, x.slice(cut)) }); }
const only = (word: string): Clip[] => clips.filter(one => one.set === 'short' && one.text === word);
for (const [i, one] of only('yes').entries()) { const stop = only('stop')[i] as Clip; for (const [kind, quiet] of [['h', 0.5], ['i', 1.5]] as const) takes.push({ id: `${kind}-${String(i)}`, kind, parts: ['yes', 'stop'], sound: glue(await load(one.id), quiet, await load(stop.id)) }); }
await writeFile(join(outDir, 'takes.json'), JSON.stringify(takes.map(({ sound: _, ...one }) => one), null, 1));
let at = 0;
for (const noise of ['bare', 'room60']) for (const take of takes) { const x = noise === 'bare' ? take.sound : take.sound.map(y => Math.max(-1, Math.min(1, y + ((room[at++ % room.length] as number) * 0.001) / roomRms))); await writeFile(join(outDir, `${noise}-${take.id}.wav`), wavOf(x.length / S, [{ at: 0, pcm: Int16Array.from(x, y => Math.round(Math.max(-1, Math.min(1, y)) * 32767)) }])); }
console.log(`${String(takes.length)} takes`);
