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
export const soundOf = async (dir: string, clip: Clip): Promise<Float32Array> =>
  Float32Array.from(await readPcm(join(dir, `${clip.id}.wav`)), sample => sample / 32768);
