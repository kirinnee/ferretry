/**
 * TinyASR's WebAssembly over the set, one thread: `bun run-tinyasr.ts <setDir> <modelDir> <wasm> <outFile> <pack> <way> [sets]`.
 * way: `whole4`, `whole1` (after Stop, beam 4 or 1), `live` (pieces of 100 ms, as a call), `hints` (whole4 with names given beforehand), `found` (its
 * language finder picks the language and with it the pack; sound in another language than we have a pack for is heard as English).
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readSet, soundOf, type Heard, type Result } from './read.ts';
import { TinyAsr } from './tinyasr.ts';

const [setDir, modelDir, wasmFile, outFile, pack, way, only] = process.argv.slice(2) as string[];
if (way === undefined) throw new Error('usage: bun run-tinyasr.ts <setDir> <modelDir> <wasm> <outFile> <pack> <way> [sets]');
const unpacked = async (name: string): Promise<Uint8Array> => Bun.gunzipSync(new Uint8Array(await readFile(join(modelDir as string, name))));
const size = async (name: string): Promise<number> => Bun.file(name.includes('/') ? name : join(modelDir as string, name)).size;
const wasm = await readFile(wasmFile as string);
const vad = await unpacked('silero_vad.onnx.gz');
/** Names a chat could give beforehand; half of them are said nowhere in the set. */
const HINTS =
  'Ferretry, session.ts, README.md, package.json, voice-host-client.ts, engine-install, ripgrep, kubernetes, postgres, redis, sqlite, eslint, Codex, Claude, worktree, yaml, json, npm, bun, nix flake, relay.ts, warden, passkey, wrangler, playwright, zod, tmux, systemd, cloudflared, vite';
/** The languages the call's engine of today knows and tinyasr has. */
const AMONG = 'en,de,es,fr,it,pt,nl,pl,ru,uk,cs,sk,sl,hr,bg,ro,hu,fi,et,lv,lt,da,sv,el';
const PACKS: Record<string, string> = { en: 'en-ru-uk', de: 'fr-de', es: 'en-es-it-pt' };

const began = performance.now();
const engines = new Map<string, TinyAsr>();
async function engineFor(name: string): Promise<TinyAsr> {
  const known = engines.get(name);
  if (known !== undefined) return known;
  const made = await TinyAsr.start(wasm);
  made.load(await unpacked(`${name}.tzf.gz`), vad);
  engines.set(name, made);
  return made;
}
const packs = way === 'found' ? Object.values(PACKS) : [pack as string];
for (const name of packs) await engineFor(name);
const finder = await engineFor(packs[0] as string);
if (way === 'found') finder.loadFinder(await unpacked('tinylid.bin.gz'), vad);
const loadMs = performance.now() - began;

const all = await readSet(setDir as string);
const sets = only?.split(',');
const clips = all.filter(clip => sets === undefined || sets.includes(clip.set));
const warm = clips[0];
if (warm !== undefined) (await engineFor(packs[0] as string)).whole(await soundOf(setDir as string, warm), warm.lang, 1);
let seconds = 0;
const cpu = process.cpuUsage();
const heard: Heard[] = [];
/** What there is so far: written again and again, so that a run that is cut off still gives the sets it has finished. */
async function sofar(): Promise<Result> {
  const used = process.cpuUsage(cpu);
  const top = /VmHWM:\s+(\d+) kB/u.exec(await readFile('/proc/self/status', 'utf8'))?.[1];
  return {
    engine: `TinyASR ${way === 'found' ? 'finder' : (pack as string)} ${way}${process.env.TAG ?? ''}`,
    where: `Bun, WebAssembly, one thread, ${process.platform} ${process.arch}`,
    downloadBytes: (await size(wasmFile as string)) + (await size('silero_vad.onnx.gz')) + (await Promise.all([...packs.map(name => `${name}.tzf.gz`), ...(way === 'found' ? ['tinylid.bin.gz'] : [])].map(size))).reduce((a, b) => a + b, 0),
    loadMs,
    ...(top === undefined ? {} : { topMiB: Number(top) / 1024 }),
    cpuPerSecond: (used.user + used.system) / 1e6 / Math.max(1, seconds),
    heard,
  };
}
for (const [n, clip] of clips.entries()) {
  const pcm = await soundOf(setDir as string, clip);
  seconds += clip.seconds;
  const start = performance.now();
  if (way === 'live') {
    const live = (await engineFor(pack as string)).live(pcm, clip.lang, 0);
    heard.push({ id: clip.id, text: live.text, ms: live.finishMs, note: { slowestMs: live.slowestMs, pushMs: live.pushMs, firstWordAt: live.firstWordAt } });
  } else if (way === 'found') {
    const lang = finder.find(pcm, AMONG);
    const finderMs = performance.now() - start;
    const use = lang !== null && lang in PACKS ? lang : 'en';
    const text = lang === null ? '' : (await engineFor(PACKS[use] as string)).whole(pcm, use, 0);
    heard.push({ id: clip.id, text, ms: performance.now() - start, note: { lang, finderMs } });
  } else if (way === 'both') {
    const engine = await engineFor(pack as string);
    const four = engine.whole(pcm, clip.lang, 0), fourMs = performance.now() - start;
    const one = engine.whole(pcm, clip.lang, 1), oneMs = performance.now() - start - fourMs;
    heard.push({ id: clip.id, text: four, ms: fourMs, note: { four, one, fourMs, oneMs } as never });
  } else {
    const text = (await engineFor(pack as string)).whole(pcm, clip.lang, way === 'whole1' ? 1 : 0, way === 'hints' ? HINTS : undefined);
    heard.push({ id: clip.id, text, ms: performance.now() - start });
  }
  if (n % 200 === 0) console.log(`${pack as string} ${way}: ${String(n)} of ${String(clips.length)}`);
  if (n % 50 === 49) await writeFile(outFile as string, JSON.stringify(await sofar()));
}
const result = await sofar();
await writeFile(outFile as string, JSON.stringify(result, null, 1));
console.log(`DONE|${result.engine}|${String(heard.length)}|wasm ${String([...engines.values()].map(one => Math.round(one.memoryBytes() / 1048576)))} MiB`);
