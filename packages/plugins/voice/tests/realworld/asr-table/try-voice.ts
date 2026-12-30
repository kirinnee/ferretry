/** WHERE IS A VOICE NOTICED: `bun try-voice.ts <setDir> <soundsDir>/dictate <engineDir>`: the pause detector's own chances over a dictation (throwaway: `spans.ts` answers them for an odd length). */
import { join } from 'node:path';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { spansFromProbabilities } from '../../../daemon/lib/engine/spans.ts';
import { DiskFiles, nativeFor, nativeHost } from '../disk-files.ts';
import { readPcm } from '../voice-rig/clip.ts';
import { readSet } from './read.ts';
const [setDir, dir, engineDir] = process.argv.slice(2) as [string, string, string];
const clock = { after: (delay: unknown, fn: () => void) => { const timer = setTimeout(fn, Number(delay)); return () => clearTimeout(timer); } } as never;
const engine = new SpeechEngine({ http: { request: async (url: string, init?: RequestInit) => await fetch(url, { redirect: 'manual', ...init }) }, clock, files: new DiskFiles(engineDir), machine: () => 'measuring', native: nativeFor(undefined), start: () => nativeHost('speech') as SpeechThread, log: { info: () => undefined, warn: console.log } } as never);
await engine.install(); await engine.settled();
const S = 16_000, seconds = new Map((await readSet(setDir)).map(one => [one.id, one.seconds]));
const chances = async (pcm: Float32Array): Promise<number[]> => (await engine.detectSpeech(pcm.length % 2 === 1 ? pcm : pcm.slice(0, -1))).map(one => one.end);
interface Take { id: string; kind: string; parts: string[]; clips: string[]; quiet: number }
const takes = JSON.parse(await Bun.file(join(dir, 'takes.json')).text()) as Take[];
const tally: Record<string, number> = {}; const add = (key: string, n = 1): void => { tally[key] = (tally[key] ?? 0) + n; };
const hits = (p: readonly number[], from: number, to: number, start: number, end: number, least: number): boolean => { let run = 0, open = false; for (let i = Math.floor((from * S) / 512); i < Math.min(p.length, (to * S) / 512); i += 1) { const x = p[i] as number; if (!open && x > start) { open = true; run = 0; } if (open) { if (x >= end) run += 1; else open = false; if (run >= least) return true; } } return false; };
const RULES: [string, number, number, number][] = [['today .5/.35/8', 0.5, 0.35, 8], ['.5/.35/4', 0.5, 0.35, 4], ['.5/.35/2', 0.5, 0.35, 2], ['.3/.2/8', 0.3, 0.2, 8], ['.3/.2/4', 0.3, 0.2, 4], ['.2/.15/4', 0.2, 0.15, 4], ['.1/.08/4', 0.1, 0.08, 4]];
let shown = 0;
for (const noise of ['bare', 'hiss60', 'room60']) for (const take of takes) {
  const pcm = Float32Array.from(await readPcm(join(dir, `${noise}-${take.id}.wav`)), x => x / 32768), whole = await chances(pcm);
  const at0 = 0.5, end0 = at0 + (seconds.get(take.clips[0] as string) as number), at1 = end0 + take.quiet, end1 = take.clips[1] === undefined ? undefined : at1 + (seconds.get(take.clips[1]) as number);
  const short = (one: string | undefined): boolean => one?.startsWith('short-') === true;
  // The sets put half a second of zeros around a short word.
  const spots: [string, number, number][] = [[short(take.clips[0]) ? 'a short word, first' : 'a sentence, first', at0, end0]];
  if (end1 !== undefined) spots.push([short(take.clips[1]) ? `a short word after ${short(take.clips[0]) ? 'a short word' : 'a sentence'}` : 'a sentence, second', at1, end1], ['QUIET between', end0 + 0.3, at1]); else spots.push(['QUIET behind', end0 + 0.3, pcm.length / S]);
  for (const [name, from, to] of spots) {
    const key = `${noise} | ${name}`; add(`${key} | of`);
    for (const [rule, a, b, n] of RULES) if (hits(whole, from, to, a, b, n)) add(`${key} | ${rule}`);
    // As a call looks: two seconds at a time, every fifth of a second, each with a fresh memory.
    let seen = false; for (let t = from + 0.2; t < to + 0.6 && !seen; t += 0.2) { const a = Math.max(0, t - 2), part = pcm.slice(Math.round(a * S), Math.round(t * S)); const p = await chances(part); seen = spansFromProbabilities(p, part.length + (part.length % 2)).some(one => a + one.end / S > from + 0.05 && a + one.start / S < to && a + one.end / S < to + 0.7); }
    if (seen) add(`${key} | in windows`);
    if (name.startsWith('a short word after') && noise === 'bare' && !hits(whole, from, to, 0.5, 0.35, 8) && shown < 12) { shown += 1; console.log(`missed ${take.id} "${take.parts[1] as string}" windows ${String(seen)}: ${whole.slice(Math.floor((from * S) / 512), Math.ceil((to * S) / 512)).map(x => Math.round(x * 100)).join(' ')}`); }
  }
}
for (const [key, n] of Object.entries(tally)) if (key.endsWith('| of')) { const k = key.slice(0, -5); console.log(`${k}: of ${String(n)}: in windows ${String(tally[`${k} | in windows`] ?? 0)}; ${RULES.map(([r]) => `${r} ${String(tally[`${k} | ${r}`] ?? 0)}`).join('; ')}`); }
console.log('DONE'); process.exit(0);
