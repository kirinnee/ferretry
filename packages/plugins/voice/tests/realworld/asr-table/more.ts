/**
 * MORE TAKES FOR THE LONG QUIET: `bun more.ts <setDir> <engineDir> <outDir>` (needs ffmpeg, curl, tar, FY_NATIVE_LD). All open recordings, nobody we know.
 *   f, g   one sentence with a quiet of 1.5 / 3 s inside it         h, i, j  "yes", 1.5 / 2.5 / 3.5 s, "stop"        k, l  a sentence, 1.5 / 2.5 s, a short word
 *   m      a German, Spanish or French sentence, 4 s, ONE word of another sentence of that language; n: three words of it
 *   o      a sentence, 2 s, a sound that is no speech, 2 s, a sentence;  p  a sentence, 4 s, such a sound (ESC-50, CC BY-NC 3.0, measured only)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { DiskFiles, nativeFor, nativeHost } from '../disk-files.ts';
import { readPcm, wavOf } from '../voice-rig/clip.ts';
import { readSet, type Clip } from './read.ts';
const [setDir, engineDir, outDir] = process.argv.slice(2) as [string, string, string];
const S = 16_000, raw = `${outDir}-raw`; await mkdir(outDir, { recursive: true }); await mkdir(raw, { recursive: true });
const sh = async (command: string): Promise<void> => { if ((await Bun.spawn(['bash', '-o', 'pipefail', '-c', command], { stdout: 'inherit', stderr: 'inherit' }).exited) !== 0) throw new Error(command.slice(0, 200)); };
const floats = async (path: string): Promise<Float32Array> => Float32Array.from(await readPcm(path), x => x / 32768);
const wav = async (from: string, id: string): Promise<Float32Array> => { const to = join(raw, `${id}.16k.wav`); await sh(`ffmpeg -nostdin -v error -y -i '${from}' -ac 1 -ar 16000 -c:a pcm_s16le -fflags +bitexact -flags:a +bitexact '${to}'`); return await floats(to); };
const spread = <T>(all: readonly T[], count: number): T[] => (all.length <= count ? [...all] : Array.from({ length: count }, (_, i) => all[Math.floor((i * all.length) / count)] as T));
const clips = await readSet(setDir), load = async (one: Clip): Promise<Float32Array> => await floats(join(setDir, `${one.id}.wav`));
interface Take { id: string; kind: string; parts: string[]; sound: Float32Array }
const takes: Take[] = [], still = (seconds: number): Float32Array => new Float32Array(Math.round(seconds * S));
const add = (kind: string, id: string, parts: string[], ...sounds: Float32Array[]): void => { const all = [still(0.5), ...sounds, still(0.5)], out = new Float32Array(all.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of all) { out.set(x, at); at += x.length; } takes.push({ id: `${kind}-${id}`, kind, parts, sound: out }); };
/** The quietest 100 ms in the middle third: between two words, mostly. */
const middle = (x: Float32Array): number => { let best = 0, least = Infinity; for (let at = Math.floor(x.length / 3); at < (2 * x.length) / 3; at += 160) { let n = 0; for (let i = at; i < at + 1600; i += 1) n += (x[i] ?? 0) ** 2; if (n < least) { least = n; best = at + 800; } } return best; };
const clean = clips.filter(one => one.set === 'clean' && one.seconds > 3 && one.seconds < 9), some = spread(clean, 30), more = spread(clean, 61);
for (const one of some) { const x = await load(one), cut = middle(x); add('f', one.id, [one.text], x.slice(0, cut), still(1.5), x.slice(cut)); add('g', one.id, [one.text], x.slice(0, cut), still(3), x.slice(cut)); }
// A short word has half a second of nothing on both sides of it in the set.
const only = (word: string): Clip[] => clips.filter(one => one.set === 'short' && one.text === word);
for (const [i, one] of only('yes').entries()) { const a = await load(one), b = await load(only('stop')[i] as Clip); add('h', String(i), ['yes', 'stop'], a, still(0.5), b); add('i', String(i), ['yes', 'stop'], a, still(1.5), b); add('j', String(i), ['yes', 'stop'], a, still(2.5), b); }
const LAST = ['yes', 'no', 'stop', 'go'];
for (const [i, one] of spread(clean, 20).entries()) { const word = only(LAST[i % 4] as string)[i] as Clip, a = await load(one), b = await load(word); add('k', String(i), [one.text, word.text], a, still(1), b); add('l', String(i), [one.text, word.text], a, still(2), b); }
// Another language. The word is cut out of another sentence at the times the engine itself gives.
const engine = new SpeechEngine({ http: { request: async (url: string) => await fetch(url, { redirect: 'manual' }) }, clock: { after: (delay: unknown, fn: () => void) => { const timer = setTimeout(fn, Number(delay)); return () => clearTimeout(timer); } } as never, files: new DiskFiles(engineDir), machine: () => 'measuring', native: nativeFor(undefined), start: () => nativeHost('speech') as SpeechThread, log: { info: () => undefined, warn: console.log } } as never);
await engine.install(); await engine.settled();
const FLEURS = 'https://huggingface.co/datasets/google/fleurs/resolve/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data';
for (const place of ['de_de', 'es_419', 'fr_fr']) {
  const dir = join(raw, place); await mkdir(dir, { recursive: true }); await sh(`curl -sfL --retry 5 ${FLEURS}/${place}/audio/test.tar.gz | tar xz -C '${dir}'`);
  const rows = (await (await fetch(`${FLEURS}/${place}/test.tsv`)).text()).trim().split('\n').map(line => line.split('\t')), once = new Map<string, string[]>();
  for (const row of rows.sort((a, b) => (a[1] as string).localeCompare(b[1] as string))) if (!once.has(row[0] as string)) once.set(row[0] as string, row);
  const all = spread([...once.values()], 60); let made = 0;
  for (let i = 0; i < 30 && made < 20; i += 1) {
    const one = all[i] as string[], other = all[i + 30] as string[], a = await wav(join(dir, 'test', one[1] as string), `${place}-a${String(i)}`), b = await wav(join(dir, 'test', other[1] as string), `${place}-b${String(i)}`);
    if (a.length > 14 * S) continue;
    const words = (await engine.transcribe(b)).words ?? [], n = words.findIndex((w, k) => k > 1 && k + 4 < words.length && /^\p{L}{3,7}$/u.test(w.text) && (words[k + 1]?.startMs ?? 0) - w.startMs >= 280);
    if (n < 0) continue;
    const cut = (to: number): Float32Array => b.slice(Math.max(0, Math.round(((words[n] as { startMs: number }).startMs / 1000 - 0.06) * S)), Math.round(((words[to] as { startMs: number }).startMs / 1000) * S));
    add('m', `${place}-${String(made)}`, [one[2] as string, (words[n] as { text: string }).text], a, still(4), cut(n + 1)); add('n', `${place}-${String(made)}`, [one[2] as string, words.slice(n, n + 3).map(w => w.text).join(' ')], a, still(4), cut(n + 3)); made += 1;
  }
  console.log(`${place}: ${String(made)}`);
}
await engine.unload();
const esc = (await (await fetch('https://raw.githubusercontent.com/karolpiczak/ESC-50/master/meta/esc50.csv')).text()).trim().split('\n').slice(1).map(line => line.split(','));
let n = 0;
for (const [kind, count] of [['coughing', 12], ['door_wood_knock', 6], ['mouse_click', 6], ['keyboard_typing', 6], ['breathing', 6], ['sneezing', 6], ['footsteps', 6], ['laughing', 6], ['clapping', 6]] as const)
  for (const row of spread(esc.filter(one => one[3] === kind), count)) {
    const file = join(raw, `noise-${String(n)}.wav`); await sh(`curl -sfL --retry 5 https://raw.githubusercontent.com/karolpiczak/ESC-50/master/audio/${row[0] as string} -o '${file}'`);
    const noise = (await wav(file, `noise-${String(n)}`)).slice(0, Math.round(1.5 * S)), a = more[n] as Clip, b = more[(n + 17) % more.length] as Clip;
    add('o', `${kind}-${String(n)}`, [a.text, b.text], await load(a), still(2), noise, still(2), await load(b)); add('p', `${kind}-${String(n)}`, [a.text], await load(a), still(4), noise); n += 1;
  }
await writeFile(join(outDir, 'takes.json'), JSON.stringify(takes.map(({ sound: _, ...one }) => one), null, 1));
for (const take of takes) await writeFile(join(outDir, `bare-${take.id}.wav`), wavOf(take.sound.length / S, [{ at: 0, pcm: Int16Array.from(take.sound, y => Math.round(Math.max(-1, Math.min(1, y)) * 32767)) }]));
console.log(JSON.stringify(Object.fromEntries([...new Set(takes.map(one => one.kind))].map(kind => [kind, takes.filter(one => one.kind === kind).length])))); process.exit(0);
