/**
 * ONE SET OF SOUNDS FOR TWO MEASUREMENTS: `bun sounds.ts <setDir> <noiseWav> <outDir>`. The same recordings as in `set.ts`, with nothing, a longer silence, an even
 * hiss or a real room's noise. The same bytes on every machine (`SUMS` says so).
 *   <outDir>/<way>/            set.json and one wav per recording: for an engine alone (`run-today.ts <outDir>/<way> ...`)
 *   <outDir>/call/<way>-<n>.wav, words.json   the 120 short words, one every 5 s, 30 in a file, the noise going on all the time: for a call or a microphone
 * Loudness is the mean (RMS) below full scale, over the noise alone. Room: DEMAND, OOFFICE, channel 1, zenodo.org/records/1227121.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readPcm, wavOf } from '../voice-rig/clip.ts';
import { readSet, type Clip } from './read.ts';

const [setDir, noiseWav, outDir] = process.argv.slice(2) as string[];
if (outDir === undefined) throw new Error('usage: bun sounds.ts <setDir> <noiseWav> <outDir>');
const SECOND = 16_000;
const room = Float32Array.from(await readPcm(noiseWav as string), x => x / 32768);
const rms = (x: Float32Array): number => Math.sqrt(x.reduce((sum, one) => sum + one * one, 0) / x.length);
const roomRms = rms(room);
let state = 12345;
const even = (): number => { state = (Math.imul(state, 1664525) + 1013904223) | 0; return state / 2147483648; }; // -1..1, its RMS is 1/sqrt(3)
type Noise = 'none' | 'hiss' | 'room';
interface Way { readonly noise: Noise; readonly below: number; readonly before: number; readonly behind: number; readonly sets: readonly string[] }
const both = ['short', 'accents'], short = ['short'];
const WAYS: Record<string, Way> = {
  bare: { noise: 'none', below: 0, before: 0, behind: 0, sets: both },
  silence: { noise: 'none', below: 0, before: 0.5, behind: 0.6, sets: both },
  hiss60: { noise: 'hiss', below: 60, before: 0, behind: 0, sets: both },
  'hiss60-silence': { noise: 'hiss', below: 60, before: 0.5, behind: 0.6, sets: short },
  hiss70: { noise: 'hiss', below: 70, before: 0, behind: 0, sets: short },
  hiss50: { noise: 'hiss', below: 50, before: 0, behind: 0, sets: short },
  room60: { noise: 'room', below: 60, before: 0, behind: 0, sets: both },
  room45: { noise: 'room', below: 45, before: 0, behind: 0, sets: both },
};
let roomAt = 0;
function over(sound: Float32Array, noise: Noise, below: number): Float32Array {
  if (noise === 'none') return sound;
  const loud = 10 ** (-below / 20);
  return sound.map(x => {
    const add = noise === 'hiss' ? even() * loud * Math.sqrt(3) : ((room[roomAt++ % room.length] as number) * loud) / roomRms;
    return Math.max(-1, Math.min(1, x + add));
  });
}
const to16 = (x: Float32Array): Int16Array => Int16Array.from(x, one => Math.max(-32768, Math.min(32767, Math.round(one * 32768))));
const save = async (path: string, x: Float32Array): Promise<void> => await writeFile(path, wavOf(x.length / SECOND, [{ at: 0, pcm: to16(x) }]));
const clips = await readSet(setDir as string);
const sounds = new Map<string, Float32Array>();
for (const clip of clips.filter(one => both.includes(one.set))) sounds.set(clip.id, Float32Array.from(await readPcm(join(setDir as string, `${clip.id}.wav`)), x => x / 32768));
for (const [name, way] of Object.entries(WAYS)) {
  await mkdir(join(outDir, name), { recursive: true });
  const mine: Clip[] = [];
  for (const clip of clips.filter(one => way.sets.includes(one.set))) {
    const said = sounds.get(clip.id) as Float32Array;
    const whole = new Float32Array(said.length + Math.round((way.before + way.behind) * SECOND));
    whole.set(said, Math.round(way.before * SECOND));
    await save(join(outDir, name, `${clip.id}.wav`), over(whole, way.noise, way.below));
    mine.push({ ...clip, seconds: whole.length / SECOND });
  }
  await writeFile(join(outDir, name, 'set.json'), JSON.stringify(mine, null, 1));
}
// For the call: no zeros the set put around a word are left alone, the noise goes on through every pause.
const EVERY = 5, FIRST = 3, IN_ONE = 30;
await mkdir(join(outDir, 'call'), { recursive: true });
// Words in turn (yes, no, stop, ...), so that every file holds each of them.
const groups = Object.values(Object.groupBy(clips.filter(one => one.set === 'short'), one => one.text)) as Clip[][];
const words = Array.from({ length: Math.max(...groups.map(one => one.length)) }, (_, i) => groups.flatMap(group => (group[i] === undefined ? [] : [group[i]]))).flat();
const files = Array.from({ length: Math.ceil(words.length / IN_ONE) }, (_, i) => words.slice(i * IN_ONE, (i + 1) * IN_ONE));
await writeFile(join(outDir, 'call', 'words.json'), JSON.stringify(files.map((of, n) => ({ file: n, words: of.map((clip, i) => ({ id: clip.id, text: clip.text, at: FIRST + i * EVERY, seconds: clip.seconds })) })), null, 1));
for (const name of ['bare', 'hiss60', 'room60', 'room45'])
  for (const [n, of] of files.entries()) {
    const line = new Float32Array((FIRST + of.length * EVERY + 2) * SECOND);
    of.forEach((clip, i) => line.set(sounds.get(clip.id) as Float32Array, (FIRST + i * EVERY) * SECOND));
    const way = WAYS[name] as Way;
    await save(join(outDir, 'call', `${name}-${String(n)}.wav`), over(line, way.noise, way.below));
  }
// For a dictation through the computer: ONE take, a pause is part of it. (a) a word, then 3 s of quiet; (b) two sentences with 4 s of quiet between; (c) talk with an accent, then 3 s. (d) 'yes', 4 s, 'stop'. (e) a sentence, 4 s, one short word.
await mkdir(join(outDir, 'dictate'), { recursive: true });
const clean = clips.filter(one => one.set === 'clean' && one.seconds < 6.5), readers = Object.values(Object.groupBy(clean, one => one.id.split('-')[1] as string)) as Clip[][];
for (const clip of clean) sounds.set(clip.id, Float32Array.from(await readPcm(join(setDir as string, `${clip.id}.wav`)), x => x / 32768));
const only = (word: string): Clip[] => clips.filter(one => one.set === 'short' && one.text === word), LAST = ['yes', 'no', 'stop', 'go'];
const takes: { id: string; kind: string; parts: string[]; clips: string[]; quiet: number; behind: number }[] = [
  ...clips.filter(one => one.set === 'short' && ['yes', 'no', 'stop', 'go'].includes(one.text)).map(one => ({ id: `a-${one.id}`, kind: 'a', parts: [one.text], clips: [one.id], quiet: 0, behind: 3 })),
  ...readers.filter(of => of.length >= 2).slice(0, 40).map(of => ({ id: `b-${(of[0] as Clip).id}`, kind: 'b', parts: of.slice(0, 2).map(one => one.text), clips: of.slice(0, 2).map(one => one.id), quiet: 4, behind: 0.5 })),
  ...clips.filter(one => one.set === 'accents').filter((_, i) => i % 3 === 0).map(one => ({ id: `c-${one.id}`, kind: 'c', parts: [one.text], clips: [one.id], quiet: 0, behind: 3 })),
  ...only('yes').slice(0, 20).map((one, i) => { const stop = only('stop')[i] as Clip; return { id: `d-${String(i)}`, kind: 'd', parts: [one.text, stop.text], clips: [one.id, stop.id], quiet: 4, behind: 0.5 }; }),
  ...readers.slice(0, 20).map((of, i) => { const said = of.at(-1) as Clip, word = only(LAST[i % 4] as string)[i] as Clip; return { id: `e-${String(i)}`, kind: 'e', parts: [said.text, word.text], clips: [said.id, word.id], quiet: 4, behind: 0.5 }; }),
];
await writeFile(join(outDir, 'dictate', 'takes.json'), JSON.stringify(takes, null, 1));
for (const name of ['bare', 'hiss60', 'room60'])
  for (const take of takes) {
    const said = take.clips.map(id => sounds.get(id) as Float32Array);
    const whole = new Float32Array(Math.round((0.5 + take.behind + take.quiet * (said.length - 1)) * SECOND) + said.reduce((sum, one) => sum + one.length, 0));
    let at = SECOND / 2;
    for (const one of said) { whole.set(one, at); at += one.length + take.quiet * SECOND; }
    const way = WAYS[name] as Way;
    await save(join(outDir, 'dictate', `${name}-${take.id}.wav`), over(whole, way.noise, way.below));
  }
console.log(`takes ${JSON.stringify(Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map(kind => [kind, takes.filter(one => one.kind === kind).length])))}`);
console.log(`ways ${Object.keys(WAYS).join(' ')}; ${String(words.length)} words in ${String(files.length)} files; room's own loudness ${(20 * Math.log10(roomRms)).toFixed(1)} dB`);
