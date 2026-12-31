/**
 * The accuracy clips: realistic dev-chat sentences spoken by the daemon's own Kokoro voice (synthetic, no real person), 16 kHz
 * mono, plus the existing eSpeak `clip-5s.wav`. One clip has a 1.4 s pause mid-sentence (longer than voice mode's 1.0 s turn
 * end): the shape of a real spoken turn, where a pause this long can fall in the middle of a sentence.
 *
 *   bun clips.ts <outDir>        # writes <name>.wav for each clip and refs.json
 */
import { mkdir, writeFile, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { wavOf } from '../voice-rig/clip.ts';

export interface ClipSpec {
  readonly name: string;
  /** The parts spoken, with the silence (seconds) BEFORE each. */
  readonly parts: readonly { readonly gap: number; readonly text: string }[];
}

export const CLIPS: readonly ClipSpec[] = [
  {
    name: 'rebase',
    parts: [{ gap: 0.5, text: 'Can you rebase the PR onto main and rerun the TypeScript checks before I merge it?' }],
  },
  {
    name: 'session-file',
    parts: [
      {
        gap: 0.5,
        text: 'Open session dot ts in the voice plugin, and look at the finish turn function. I think the cut is too early.',
      },
    ],
  },
  {
    name: 'daemon-logs',
    parts: [
      {
        gap: 0.5,
        text: 'The daemon crashed again after the release, so please check the logs and tell me which commit broke it.',
      },
    ],
  },
  {
    name: 'pause',
    parts: [
      { gap: 0.5, text: 'I think we should move the config into a YAML file,' },
      { gap: 1.4, text: 'and then write a unit test for the parser.' },
    ],
  },
  {
    name: 'long',
    parts: [
      {
        gap: 0.5,
        text:
          'Okay, here is the plan for today. First, pull the latest main and rebase the voice branch. ' +
          'Then run the unit tests and the integration tests, and if anything fails, fix it in a separate commit. ' +
          'After that, open a pull request, ask Claude Code to review it, and ping me when CI is green.',
      },
    ],
  },
  {
    name: 'vocab',
    parts: [
      { gap: 0.5, text: 'Is Ferretry running on the newest version? Restart the daemon and check the Kokoro voice.' },
    ],
  },
];

export const ESPEAK = { name: 'espeak-5s', text: 'Please fix the login redirect and run the tests again.' };

export const referenceOf = (spec: ClipSpec): string => spec.parts.map(part => part.text).join(' ');

const toPcm = (samples: Float32Array): Int16Array =>
  Int16Array.from(samples, sample => Math.max(-32768, Math.min(32767, Math.round(sample * 32767))));

if (import.meta.main) {
  const out = process.argv[2];
  if (out === undefined) throw new Error('usage: bun clips.ts <outDir>');
  await mkdir(out, { recursive: true });
  const { startReplyOnly } = await import('./engines.ts');
  const reply = await startReplyOnly();
  const refs: Record<string, string> = {};
  try {
    for (const spec of CLIPS) {
      const placed: { at: number; pcm: Int16Array }[] = [];
      let at = 0;
      for (const part of spec.parts) {
        at += part.gap;
        const spoken = await reply.speak(part.text);
        // Kokoro pads each line with a little silence of its own; it stays, as a person's breath would.
        placed.push({ at, pcm: toPcm(spoken.samples) });
        at += spoken.samples.length / 16_000;
      }
      await writeFile(join(out, `${spec.name}.wav`), wavOf(at + 0.6, placed));
      refs[spec.name] = referenceOf(spec);
      console.log(`${spec.name}: ${(at + 0.6).toFixed(1)} s`);
    }
  } finally {
    await reply.unload();
  }
  await copyFile(join(import.meta.dir, '../dev/speed-bench/clip-5s.wav'), join(out, `${ESPEAK.name}.wav`));
  refs[ESPEAK.name] = ESPEAK.text;
  await writeFile(join(out, 'refs.json'), JSON.stringify(refs, null, 2));
  console.log(`wrote ${String(Object.keys(refs).length)} clips to ${out}`);
  process.exit(0);
}
