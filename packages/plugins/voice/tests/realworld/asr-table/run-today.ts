/**
 * TODAY'S ENGINES over the set, on this computer: `bun run-today.ts <setDir> <engineDir> <outFile> <fast|google|google-small|parakeet-110m> [sets]`.
 * `fast`: the call's engine (Parakeet 0.6B, sherpa-onnx), the whole turn at its end, as a call does. Google's two: the turn in pieces of 100 ms, as a
 * call gives it; `ms` is the time from the last piece to the text. `parakeet-110m`: dictation's model on the computer's native library, for its words
 * and its work here; its time in a browser is another column. Memory and work are those of the voice host, where the engine lives.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { SHERPA_MODELS } from '../../../app/lib/stt/sherpa-models.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { GOOGLE_MODEL, GOOGLE_SMALL_MODEL, googleTargetFor } from '../../../daemon/lib/google/catalog.ts';
import type { GoogleThread } from '../../../daemon/lib/google/turns.ts';
import { NATIVE_ADDON_ROLE, nativeTargetFor, nativeThreads } from '../../../daemon/lib/native/catalog.ts';
import { loadAddon } from '../../../daemon/worker/native-addon.ts';
import { DiskFiles, liveHosts, nativeFor, nativeHost } from '../disk-files.ts';
import { readSet, soundOf, type Heard, type Result } from './read.ts';

const [setDir, engineDir, outFile, which, only] = process.argv.slice(2) as string[];
if (setDir === undefined || engineDir === undefined || outFile === undefined || which === undefined) throw new Error('usage: bun run-today.ts <setDir> <engineDir> <outFile> <engine> [sets]');
const http = { request: async (url: string) => await fetch(url, { redirect: 'manual' }) };
const clock = { after: (delay: unknown, fn: () => void) => { const timer = setTimeout(fn, Number(delay)); return () => clearTimeout(timer); } };
const small = SHERPA_MODELS[0];
await mkdir(engineDir, { recursive: true });

interface Ears { readonly name: string; readonly downloadBytes: number; readonly loadMs: number; readonly pid: () => number; hear(pcm: Float32Array): Promise<{ text: string; ms: number; note?: Record<string, unknown> }>; end(): Promise<void> }

async function machine(kind: 'fast' | 'google' | 'google-small'): Promise<Ears> {
  const google = kind !== 'fast';
  const engine = new SpeechEngine({
    http, clock: clock as never, files: new DiskFiles(engineDir as string), machine: () => 'measuring', native: nativeFor(undefined),
    ...(google ? { google: { target: googleTargetFor(process.platform, process.arch), model: GOOGLE_MODEL, small: { model: GOOGLE_SMALL_MODEL }, platform: `${process.platform}-${process.arch}` }, startGoogle: () => nativeHost('google') as GoogleThread, choice: () => kind } : {}),
    start: () => nativeHost('speech') as SpeechThread,
    log: { info: () => undefined, warn: (message: string, fields?: unknown) => console.log(message, JSON.stringify(fields ?? '')) },
  } as never);
  await engine.install(); await engine.settled();
  const view = await engine.view(); const runs = view.runtime?.kind;
  if (view.state !== 'ready' || runs !== (google ? 'google' : 'native')) throw new Error(`${kind} is not what runs: ${JSON.stringify(view).slice(0, 600)}`);
  const began = performance.now(); await engine.transcribe(new Float32Array(16_000)); const loadMs = performance.now() - began;
  return {
    name: { fast: "the call's fast engine (Parakeet 0.6B)", google: 'Google, large', 'google-small': 'Google, small' }[kind], downloadBytes: view.sizeBytes ?? 0, loadMs,
    pid: () => { const all = liveHosts(); if (all.length !== 1) throw new Error(`${String(all.length)} voice hosts`); return all[0] as number; },
    hear: async pcm => {
      if (!google) { const start = performance.now(); const { text } = await engine.transcribe(pcm); return { text, ms: performance.now() - start }; }
      const turn = await engine.openTurn(); if (turn === undefined) throw new Error('no turn');
      let firstWordAt: number | null = null, slowestMs = 0;
      for (let at = 0; at < pcm.length; at += 1600) { const t = performance.now(); const words = await turn.push(pcm.slice(at, at + 1600)); slowestMs = Math.max(slowestMs, performance.now() - t); if (firstWordAt === null && words !== undefined && words !== '') firstWordAt = (at + 1600) / 16_000; }
      const start = performance.now(); const { text } = await turn.finish(); return { text, ms: performance.now() - start, note: { firstWordAt, slowestMs } };
    },
    end: async () => await engine.unload(),
  };
}
/** Dictation's model by the native library in this very program. */
async function dictation(): Promise<Ears> {
  if (small === undefined) throw new Error('no model');
  const target = nativeTargetFor(process.platform, process.arch); if (target === undefined) throw new Error('no native library here');
  const disk = new DiskFiles(engineDir as string), models = new DiskFiles(join(engineDir as string, 'small'));
  for (const [where, files] of [[disk, target.files], [models, small.files]] as const) for (const file of await where.verify(files as never)) { const answer = await fetch(file.url); if (!answer.ok || answer.body === null) throw new Error(`${String(answer.status)} ${file.url}`); await where.put(file as never, answer.body as never); }
  const began = performance.now(); const addon = loadAddon(disk.pathOf({ role: NATIVE_ADDON_ROLE })); const path = (role: string) => models.pathOf({ role });
  const recognizer = addon.createOfflineRecognizer({ featConfig: { sampleRate: 16_000, featureDim: 80 }, modelConfig: { transducer: { encoder: path('encoder'), decoder: path('decoder'), joiner: path('joiner') }, modelType: 'nemo_transducer', tokens: path('tokens'), numThreads: nativeThreads(availableParallelism(), process.arch), provider: 'cpu', debug: 0 }, decodingMethod: 'greedy_search' });
  const hear = async (pcm: Float32Array) => { const start = performance.now(); const stream = addon.createOfflineStream(recognizer); addon.acceptWaveformOffline(stream, { sampleRate: 16_000, samples: pcm }); addon.decodeOfflineStream(recognizer, stream); const { text } = JSON.parse(addon.getOfflineStreamResultAsJson(stream)) as { text?: string }; return { text: (text ?? '').trim(), ms: performance.now() - start }; };
  await hear(new Float32Array(16_000));
  return { name: "dictation's Parakeet 110M, native", downloadBytes: [...small.files, ...target.files].reduce((sum, file) => sum + file.bytes, 0), loadMs: performance.now() - began, pid: () => process.pid, hear, end: async () => undefined };
}
/** User and system time of a program (ms); its highest memory (MiB). */
const workOf = async (pid: number): Promise<number> => { const all = (await readFile(`/proc/${String(pid)}/stat`, 'utf8')).split(') ').at(-1)?.split(' ') ?? []; return (Number(all[11]) + Number(all[12])) * 10; };
const topOf = async (pid: number): Promise<number> => Number(/VmHWM:\s+(\d+) kB/u.exec(await readFile(`/proc/${String(pid)}/status`, 'utf8'))?.[1] ?? 0) / 1024;

const ears = which === 'parakeet-110m' ? await dictation() : await machine(which as 'fast' | 'google' | 'google-small');
const sets = only?.split(','), clips = (await readSet(setDir)).filter(clip => sets === undefined || sets.includes(clip.set)).sort((x, y) => (sets === undefined ? 0 : sets.indexOf(x.set) - sets.indexOf(y.set)));
const heard: Heard[] = []; let seconds = 0; const pid = ears.pid(), before = await workOf(pid);
/** Written after every set, so that a run which is cut off still leaves the sets it has finished. */
const write = async (): Promise<Result> => { const result: Result = { engine: ears.name, where: `voice host, native, ${process.platform} ${process.arch}`, downloadBytes: ears.downloadBytes, loadMs: ears.loadMs, topMiB: await topOf(pid), cpuPerSecond: ((await workOf(pid)) - before) / 1000 / Math.max(1, seconds), heard }; await writeFile(outFile, JSON.stringify(result, null, 1)); return result; };
for (const [n, clip] of clips.entries()) { if (n > 0 && clips[n - 1]?.set !== clip.set) await write(); const got = await ears.hear(await soundOf(setDir, clip)); seconds += clip.seconds; heard.push({ id: clip.id, ...got }); if (n % 200 === 0) console.log(`${which}: ${String(n)} of ${String(clips.length)}`); }
if (ears.pid() !== pid) throw new Error('the voice host was started anew meanwhile: memory and work would be wrong');
const result = await write(); await ears.end(); console.log(`DONE|${result.engine}|${String(heard.length)}|top ${String(Math.round(result.topMiB ?? 0))} MiB`); process.exit(0);
