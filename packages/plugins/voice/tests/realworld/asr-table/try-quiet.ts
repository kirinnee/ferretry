/**
 * A DICTATION WITH A LONG QUIET, three ways, the engine alone: `bun try-quiet.ts <soundsDir>/dictate <engineDir> <outFile> <fast|google|google-small> <way,...>`.
 * today: one take, the quiet in it. short-<ms>: a quiet of more than 1 s is handed on as <ms>. parts: each spoken part alone, the texts put together.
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
import { PartedTurn } from '../../../daemon/lib/stream/parted-turn.ts';
import { errorsOf } from './count.ts';

const [dir, engineDir, outFile, which, noises] = process.argv.slice(2) as [string, string, string, string, string];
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
const glue = (parts: Float32Array[]): Float32Array => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
interface Take { readonly id: string; readonly kind: string; readonly parts: readonly string[] }
interface Run { noise: string; id: string; kind: string; parts: readonly string[]; gaps: number; text: Record<string, string> }
const takes = JSON.parse(await Bun.file(join(dir, 'takes.json')).text()) as Take[], runs: Run[] = [];
const WAYS = (process.env.WAYS ?? 'today,short-600,short-1000,parts').split(',');
const marks = (text: string): number => (text.slice(0, -1).match(/[.?!]/gu) ?? []).length;
const words = (text: string): string[] => text.toLowerCase().replace(/[^\p{L}0-9' ]+/gu, ' ').split(/\s+/u).filter(Boolean);
function found(part: string, heard: string): number {
  const a = words(part), b = words(heard);
  if (a.length === 1) return b.some(word => word === a[0] || errorsOf(part, word, true).wer === 0) ? 1 : 0;
  let row = new Array<number>(b.length + 1).fill(0);
  for (const x of a) { const next = [0]; for (let j = 1; j <= b.length; j += 1) next[j] = x === b[j - 1] ? (row[j - 1] as number) + 1 : Math.max(row[j] as number, next[j - 1] as number); row = next; }
  return (row[b.length] as number) / Math.max(1, a.length);
}
function table(): void {
  console.log(`\n### ${which}, ${String(runs.length)} takes`);
  for (const kind of 'hijklfgopmndebca') for (const noise of noises.split(',')) {
    const of = runs.filter(run => run.kind === kind && run.noise === noise); if (of.length === 0) continue;
    for (const way of WAYS) {
      const score = of.map(run => errorsOf(run.parts.join(' '), run.text[way] ?? '', true)), ref = score.reduce((n, one) => n + one.ref, 0);
      const share = (pick: (one: (typeof score)[number]) => number): string => ((100 * score.reduce((n, one) => n + pick(one), 0)) / ref).toFixed(1);
      const lost = [0, 1].map(i => of.filter(run => run.parts[i] !== undefined && found(run.parts[i] as string, run.text[way] ?? '') < 0.3).length);
      console.log(`${kind} ${noise} ${way}: ${String(of.length)} takes (${String(of.filter(run => run.gaps > 0).length)} with a quiet over 1 s): right ${String(score.filter(one => one.wer === 0).length)}, lost first ${String(lost[0])} second ${String(lost[1])}, words missing ${share(one => one.del)} wrong ${share(one => one.sub)} added ${share(one => one.ins)} %, full stops inside ${String(of.reduce((n, run) => n + marks(run.text[way] ?? ''), 0))}`);
      const bad = of.filter((run, i) => (score[i]?.wer ?? 0) > 0 && 'hijkldea'.includes(kind)).slice(0, 5);
      if (bad.length > 0) console.log(`     ${bad.map(run => `${run.parts.join(' / ').slice(-24)} > ${(run.text[way] ?? '').slice(-60)}`).join(' ; ')}`);
    }
  }
}
const ORDER = 'hijklfgopmndebca', KINDS = process.env.KINDS ?? ORDER;
const work = noises.split(',').flatMap(noise => takes.filter(take => KINDS.includes(take.kind)).map(take => ({ noise, take }))).sort((x, y) => ORDER.indexOf(x.take.kind) - ORDER.indexOf(y.take.kind));
let last = '';
for (const { noise, take } of work) {
  if (last !== '' && last !== take.kind) table();
  last = take.kind;
  const pcm = Float32Array.from(await readPcm(join(dir, `${noise}-${take.id}.wav`)), x => x / 32768);
  // As a stream looks: the last two seconds, every fifth of a second, each time with a fresh memory (over one long sound the detector misses a short word after a long quiet).
  const spans: { start: number; end: number }[] = [], text: Record<string, string> = {};
  for (let at = 0.2 * S; at < pcm.length + 0.2 * S; at += 0.2 * S) { const from = Math.max(0, at - 2 * S); for (const one of await engine.detectSpeech(pcm.slice(from, at))) spans.push({ start: from + one.start, end: from + one.end }); }
  spans.sort((x, y) => x.start - y.start);
  const parts: { start: number; end: number }[] = [];
  for (const span of spans) { const before = parts.at(-1); if (before !== undefined && span.start - before.end <= S) before.end = Math.max(before.end, span.end); else parts.push({ start: span.start, end: span.end }); }
  const cut = (from: number, to: number): Float32Array => pcm.slice(Math.max(0, Math.round(from)), Math.min(pcm.length, Math.round(to)));
  const first = parts[0], end = parts.at(-1);
  if (first === undefined || end === undefined) for (const way of WAYS) text[way] = '';
  else {
    text.today = await hear(cut(first.start - EDGE, end.end + EDGE));
    if (parts.length === 1) for (const way of WAYS) text[way] = text.today;
    else {
      for (const keep of [600, 1000].filter(one => WAYS.includes(`short-${String(one)}`))) { const half = (keep / 2000) * S; text[`short-${String(keep)}`] = await hear(glue(parts.map((p, i) => cut(p.start - (i === 0 ? EDGE : half), p.end + (i === parts.length - 1 ? EDGE : half))))); }
      for (let tries = 0; ; tries += 1) try {
        const turn = new PartedTurn(async () => await engine.openTurn());
        for (const p of parts) { const sound = cut(p.start - EDGE, p.end + EDGE); for (let at = 0; at < sound.length; at += 1600) await turn.push(sound.slice(at, at + 1600)); await turn.quiet(); }
        text.parts = (await turn.finish()).text; break;
      } catch (error) { console.log(`again: ${String(error).slice(0, 90)}`); if (tries === 5) throw error; await Bun.sleep(5_000); }
    }
  }
  runs.push({ noise, id: take.id, kind: take.kind, parts: take.parts, gaps: Math.max(0, parts.length - 1), text });
  if (runs.length % 40 === 0) { console.log(`${new Date().toISOString()} ${String(runs.length)} of ${String(work.length)}`); await writeFile(outFile, JSON.stringify(runs, null, 1)); }
}
await writeFile(outFile, JSON.stringify(runs, null, 1)); table();
for (const run of runs.filter(one => 'fgopmn'.includes(one.kind) && one.text.today !== one.text.parts)) console.log(`DIFF ${run.id} | said ...${run.parts.join(' // ').slice(-60)} | today ${run.text.today} | parts ${run.text.parts}`);
console.log('DONE'); process.exit(0);
