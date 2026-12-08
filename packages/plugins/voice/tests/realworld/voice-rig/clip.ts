/**
 * The microphone timeline of one rig session: Chrome's fake microphone plays ONE wav (silence, the clip, silence, the
 * clip again over the machine's reply, silence) and, from the first sample, the rig knows nothing about when anything
 * is said except by LISTENING to the units the phone sends (`loudUnits`). Nothing here is a guess about the clip.
 */
import { readFile } from 'node:fs/promises';

/** 16 kHz mono 16-bit samples of a wav file (the data chunk). */
export async function readPcm(path: string): Promise<Int16Array> {
  const wav = new Uint8Array(await readFile(path));
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const at = Buffer.from(wav).indexOf('data') + 8;
  return Int16Array.from({ length: (wav.byteLength - at) >> 1 }, (_, index) => view.getInt16(at + index * 2, true));
}

/** A 16 kHz mono wav holding `parts` (each: start second, samples) over silence for `seconds` in all. */
export function wavOf(
  seconds: number,
  parts: readonly { readonly at: number; readonly pcm: Int16Array }[],
): Uint8Array {
  const samples = Math.ceil(seconds * 16_000);
  const out = new Uint8Array(44 + samples * 2);
  const view = new DataView(out.buffer);
  const text = (at: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(at + index, value.charCodeAt(index));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (const part of parts) {
    const start = Math.round(part.at * 16_000);
    for (let index = 0; index < part.pcm.length && start + index < samples; index += 1)
      view.setInt16(44 + (start + index) * 2, part.pcm[index] ?? 0, true);
  }
  return out;
}

/** Root-mean-square level of 16-bit samples, 0..1. */
function rms(pcm: Int16Array): number {
  if (pcm.length === 0) return 0;
  let energy = 0;
  for (const sample of pcm) energy += (sample / 32768) ** 2;
  return Math.sqrt(energy / pcm.length);
}

/** A 40 ms unit counts as speech at this level: the barge-in detector's own floor (`MIN_SPEECH_RMS`), so the two agree. */
export const LOUD_RMS = 0.02;

/** Where speech starts and ends in `pcm` (seconds), read from 20 ms windows at {@link LOUD_RMS}; `undefined` for silence. */
export function speechSpan(pcm: Int16Array): { readonly start: number; readonly end: number } | undefined {
  const window = 320;
  let first = -1;
  let last = -1;
  for (let at = 0; at + window <= pcm.length; at += window) {
    if (rms(pcm.subarray(at, at + window)) < LOUD_RMS) continue;
    if (first < 0) first = at;
    last = at + window;
  }
  return first < 0 ? undefined : { start: first / 16_000, end: last / 16_000 };
}
