/**
 * The gate's voices. A clip folder (made by `prepare-clips.sh`, named by `FY_SPEAKER_CLIPS`) holds LibriSpeech utterances as
 * 16 kHz mono float32le raw files, `people/<speaker>/<speaker>-<chapter>-<utterance>.f32`. Nothing is ever committed: the gate
 * skips with a sentence where the folder is absent.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { RATE, windowRms } from './mix.ts';

export interface Clip {
  readonly id: string;
  readonly speaker: string;
  readonly samples: Float32Array;
}

export interface Library {
  readonly speakers: ReadonlyMap<string, readonly Clip[]>;
}

/** The folder's state: what is in it, or the one sentence that says what to do. */
export function openLibrary(dir: string | undefined): { readonly library: Library } | { readonly missing: string } {
  if (dir === undefined || dir === '')
    return {
      missing:
        'FY_SPEAKER_CLIPS is not set: make the clip folder with packages/plugins/voice/tests/realworld/speaker-gate/prepare-clips.sh <folder> and name it',
    };
  const people = join(dir, 'people');
  if (!existsSync(people) || !statSync(people).isDirectory())
    return { missing: `${people} does not exist: run prepare-clips.sh ${dir}` };
  const speakers = new Map<string, Clip[]>();
  for (const speaker of readdirSync(people).sort()) {
    const folder = join(people, speaker);
    if (!statSync(folder).isDirectory()) continue;
    const clips = readdirSync(folder)
      .filter(file => file.endsWith('.f32'))
      .sort()
      .map(file => {
        const bytes = readFileSync(join(folder, file));
        const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        return { id: file.replace(/\.f32$/u, ''), speaker, samples };
      });
    if (clips.length > 0) speakers.set(speaker, clips);
  }
  if (speakers.size < 4)
    return { missing: `${people} holds ${String(speakers.size)} speakers; the gate needs at least 4` };
  return { library: { speakers } };
}

export const seconds = (clip: { readonly samples: Float32Array }): number => clip.samples.length / RATE;

/**
 * Short utterances ("and then", "yes sir"): the stretches of a clip between pauses (>= 120 ms below -32 dB of the clip's loudest
 * window) that are 0.5-0.99 s long, with 60 ms of lead and tail. Real words from the same voice, found without a transcript.
 */
export const shortSegments = (clip: Clip): Clip[] => phraseSegments(clip, 0.5, 1);

/** The same cut for phrases of `minS` up to (not including) `maxS` seconds: the reply cell's "yes do it", "no the other one". */
export function phraseSegments(clip: Clip, minS: number, maxS: number): Clip[] {
  const windows = windowRms(clip.samples);
  const top = Math.max(0, ...windows);
  if (top === 0) return [];
  const floor = top * 10 ** (-32 / 20);
  const lowWindows = 6; // 6 x 20 ms
  const out: Clip[] = [];
  let start = -1;
  let quiet = 0;
  const close = (endWindow: number): void => {
    const from = Math.max(0, start * 320 - 960);
    const to = Math.min(clip.samples.length, endWindow * 320 + 960);
    const length = (to - from) / RATE;
    if (start >= 0 && length >= minS && length < maxS)
      out.push({
        id: `${clip.id}@${String(out.length)}`,
        speaker: clip.speaker,
        samples: clip.samples.slice(from, to),
      });
  };
  windows.forEach((rms, index) => {
    if (rms >= floor) {
      if (start < 0) start = index;
      quiet = 0;
    } else if (start >= 0) {
      quiet += 1;
      if (quiet >= lowWindows) {
        close(index - quiet + 1);
        start = -1;
        quiet = 0;
      }
    }
  });
  return out;
}
