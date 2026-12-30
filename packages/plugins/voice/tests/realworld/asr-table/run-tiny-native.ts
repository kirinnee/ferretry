/** TinyASR's NATIVE library over the set: `bun run-tiny-native.ts <setDir> <modelDir> <libtinyasr.so> <outFile> <pack> <whole4|whole1|live> <threads> [sets]`. The same three ways as its WebAssembly. */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readSet, soundOf, type Heard, type Result } from './read.ts';
import { native } from './tiny-native.ts';
const [setDir, modelDir, so, outFile, pack, way, threads, only] = process.argv.slice(2) as string[]; if (threads === undefined) throw new Error('usage: see the head of this file');
const unpacked = async (name: string): Promise<Uint8Array> => Bun.gunzipSync(new Uint8Array(await readFile(join(modelDir as string, name))));
const began = performance.now(); const tiny = native(so as string); const no = tiny.load(await unpacked(`${pack as string}.tzf.gz`), await unpacked('silero_vad.onnx.gz')); if (no !== undefined) throw new Error(no); tiny.threads(Number(threads)); const loadMs = performance.now() - began;
const sets = only?.split(','), clips = (await readSet(setDir as string)).filter(clip => sets === undefined || sets.includes(clip.set));
if (clips[0] !== undefined) tiny.whole(await soundOf(setDir as string, clips[0]), 'en', 1);
const heard: Heard[] = []; let seconds = 0; const cpu = process.cpuUsage();
for (const clip of clips) { const pcm = await soundOf(setDir as string, clip); seconds += clip.seconds; const start = performance.now();
  if (way === 'live') { const one = tiny.live(pcm, clip.lang, 100); heard.push({ id: clip.id, text: one.text, ms: one.finishMs, note: { slowestMs: one.slowestMs, eou: one.eou } }); }
  else { const text = tiny.whole(pcm, clip.lang, way === 'whole1' ? 1 : 0); heard.push({ id: clip.id, text, ms: performance.now() - start }); } }
const used = process.cpuUsage(cpu), size = (name: string): number => Bun.file(name).size;
const result: Result = { engine: `TinyASR native ${pack as string} ${way as string}, ${threads} threads`, where: `Bun, native library, ${process.platform} ${process.arch}`, downloadBytes: size(so as string) + size(join(modelDir as string, `${pack as string}.tzf.gz`)) + size(join(modelDir as string, 'silero_vad.onnx.gz')), loadMs, topMiB: Number(/VmHWM:\s+(\d+) kB/u.exec(await readFile('/proc/self/status', 'utf8'))?.[1] ?? 0) / 1024, cpuPerSecond: (used.user + used.system) / 1e6 / Math.max(1, seconds), heard };
await writeFile(outFile as string, JSON.stringify(result, null, 1)); console.log(`DONE|${result.engine}|${String(heard.length)}`); process.exit(0);
