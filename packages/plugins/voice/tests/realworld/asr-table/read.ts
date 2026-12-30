/** What the set and the engines hand to each other. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readPcm } from '../voice-rig/clip.ts';

export interface Clip {
  readonly id: string;
  readonly set: string;
  readonly lang: 'en' | 'de' | 'es';
  /** What is said; empty: nothing is. */
  readonly text: string;
  readonly seconds: number;
  readonly from: string;
}
export interface Heard {
  readonly id: string;
  readonly text: string;
  /** From the last sound given to the text (ms). */
  readonly ms: number;
  readonly note?: Record<string, unknown>;
}
export interface Result {
  readonly engine: string;
  readonly where: string;
  readonly downloadBytes?: number;
  readonly loadMs?: number;
  readonly topMiB?: number;
  /** Processor seconds for one second of sound. */
  readonly cpuPerSecond?: number;
  readonly heard: readonly Heard[];
}
export const readSet = async (dir: string): Promise<Clip[]> => JSON.parse(await readFile(join(dir, 'set.json'), 'utf8')) as Clip[];
/** What is done to the sound first, `PAD` = <seconds before>,<seconds behind>[,hiss][,cut]: hiss = a quiet one over everything (no microphone gives true zeros), cut = ends at the last sounding 20 ms, as when Stop is pressed at once. */
export const soundOf = async (dir: string, clip: Clip): Promise<Float32Array> => {
  let said = Float32Array.from(await readPcm(join(dir, `${clip.id}.wav`)), sample => sample / 32768);
  const [before, behind, ...how] = (process.env.PAD ?? '0,0').split(',');
  if (how.includes('cut')) {
    const loud = Array.from({ length: Math.floor(said.length / 320) }, (_, i) => Math.sqrt(said.subarray(i * 320, i * 320 + 320).reduce((sum, x) => sum + x * x, 0) / 320));
    const top = [...loud].sort((a, b) => b - a)[Math.floor(loud.length * 0.03)] ?? 0;
    said = said.slice(0, (loud.findLastIndex(x => x > top * 0.1) + 1) * 320);
  }
  const head = Math.round(Number(before) * 16_000), out = new Float32Array(head + said.length + Math.round(Number(behind) * 16_000));
  out.set(said, head);
  if (how.includes('hiss')) { let x = 12345; for (let i = 0; i < out.length; i += 1) { x = (Math.imul(x, 1664525) + 1013904223) | 0; out[i] = (out[i] as number) + (x / 2147483648) * 0.0017; } }
  return out;
};
