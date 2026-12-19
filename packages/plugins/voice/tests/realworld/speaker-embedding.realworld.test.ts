// Realworld: loads the real TitaNet-small through the real speaker worker and measures it. Opt-in: FY_SPEAKER_REAL=1.
import { describe, expect, test } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ReplyThread } from '../../daemon/lib/engine/ports.ts';
import { SPEAKER_MODEL } from '../../daemon/lib/speaker/catalog.ts';
import { SpeakerEmbedding } from '../../daemon/lib/speaker/embedder.ts';
import type { SpeakerThread } from '../../daemon/lib/speaker/protocol.ts';
import { REPLY_NATIVE_MODEL, REPLY_FILES } from '../../daemon/lib/reply/catalog.ts';
import { DiskFiles, nativeFor, nativeHost } from './disk-files.ts';

/**
 * THE SPEAKER EMBEDDER, REAL: the pinned model is fetched from Hugging Face by the embedder itself (the path an upgraded machine
 * takes), loaded in the speaker worker of a real voice host (a child process), and asked for voiceprints. It prints
 *  - ms per embedding for 1, 2.5, 5 and 10 s of speech (median of 7, after a warm-up, wall clock from the daemon's side: frames
 *    and the thread hop included);
 *  - the cosine of two clips of ONE voice against two different voices (the machine's own Kokoro voices, when the reply voice
 *    is installed: otherwise that part is skipped and said so).
 *
 * It needs the native speech engine's folder (FY_VOICE_ENGINE_DIR: the folder `voice-stream.realworld.test.ts` keeps or an
 * installed machine's `state/voice/models/parakeet-tdt-0.6b-v3`) and, optionally, the reply voice's (FY_REPLY_VOICE_DIR).
 * FY_SPEAKER_DIR keeps the downloaded model between runs. On a Nix shell without libstdc++, FY_NATIVE_LD names its lib folder.
 */
const ASKED = process.env.FY_SPEAKER_REAL === '1';
const clock = {
  after: (delay: unknown, fn: () => void) => {
    const timer = setTimeout(fn, Number(delay));
    return () => clearTimeout(timer);
  },
};
const LINES = [
  'I found the bug, it was a missing await, and I have fixed it.',
  'The build is green again and the review comments are all answered.',
  'Please open the settings page and turn the voice lock on for me.',
];
/** af_heart, then a second voice of each kind: Kokoro's own speaker ids. */
const VOICES = { heart: 3, adam: 11, michael: 16 } as const;
const cosine = (a: Float32Array, b: Float32Array): number =>
  a.reduce((sum, value, at) => sum + value * (b[at] ?? 0), 0);
const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
const tile = (clip: Float32Array, seconds: number): Float32Array => {
  const out = new Float32Array(Math.round(seconds * 16_000));
  for (let at = 0; at < out.length; at += clip.length)
    out.set(clip.subarray(0, Math.min(clip.length, out.length - at)), at);
  return out;
};

describe.skipIf(!ASKED)('the speaker embedder with the real model', () => {
  test('fetches its model, embeds in its own thread, and tells one voice from another', async () => {
    const engineDir = process.env.FY_VOICE_ENGINE_DIR ?? '';
    const native = nativeFor('native');
    expect(native.target).toBeDefined();
    const files = new DiskFiles(process.env.FY_SPEAKER_DIR ?? (await mkdtemp(join(tmpdir(), 'speaker-'))));
    const speaker = new SpeakerEmbedding({
      http: { request: async (url, init) => await fetch(url, init) },
      clock: clock as never,
      engineFiles: new DiskFiles(engineDir),
      files,
      native,
      start: () => nativeHost('speaker') as SpeakerThread,
      log: { info: () => undefined, warn: (message, fields) => console.warn(message, fields) },
    });
    try {
      // An upgraded machine: the model is not there at first use. Not ok (and a fetch starts); a moment later it is.
      const first = await speaker.available();
      if (!first.ok) {
        console.log('first use:', first.sentence);
        await speaker.settled();
      }
      const ready = await speaker.available();
      expect(ready).toEqual({ ok: true });
      expect(await files.verify([SPEAKER_MODEL])).toEqual([]);

      // Speech to measure: the machine's own voices when the reply voice is installed.
      const replyDir = process.env.FY_REPLY_VOICE_DIR;
      const spoken = new Map<string, Float32Array>();
      if (replyDir !== undefined) {
        const reply = nativeHost('reply') as ReplyThread;
        const dir = new DiskFiles(replyDir);
        const path = (role: string) => dir.pathOf({ role });
        const addon = native.target?.files.find(file => file.role === 'sherpa-onnx.node');
        await reply.call({
          kind: 'load',
          engine: 'native',
          addon: path(addon?.role ?? ''),
          threads: 4,
          paths: {
            model: path(REPLY_NATIVE_MODEL.role),
            voices: path('voices'),
            tokens: path('tokens'),
            lexicon: path('lexicon'),
          },
        });
        for (const [name, id] of Object.entries(VOICES))
          for (const [index, text] of LINES.entries()) {
            const made = await reply.call({ kind: 'speak', text, speaker: id });
            if (made.kind === 'speak') spoken.set(`${name}${index}`, made.samples);
          }
        void REPLY_FILES;
        await reply.terminate();
      }

      const clip =
        spoken.get('heart0') ??
        new Float32Array(16_000 * 3).map((_, at) => Math.sin(at / 20) * 0.2 * Math.sin(at / 4000));
      await speaker.embed(tile(clip, 2)); // warm-up
      const rows: string[] = [];
      for (const seconds of [1, 2.5, 5, 10]) {
        const audio = tile(clip, seconds);
        const times: number[] = [];
        for (let run = 0; run < 7; run += 1) {
          const started = performance.now();
          const embedding = await speaker.embed(audio);
          times.push(performance.now() - started);
          expect(embedding.length).toBe(192);
          expect(Math.abs(Math.hypot(...embedding) - 1)).toBeLessThan(1e-4);
        }
        rows.push(`${seconds} s of speech: ${median(times).toFixed(1)} ms per embedding (median of 7, one thread)`);
      }
      console.log(`speaker embedding (TitaNet-small, native, 1 thread)\n  ${rows.join('\n  ')}`);

      if (spoken.size === 0) {
        console.log('same voice vs two voices: skipped (the reply voice is not installed: set FY_REPLY_VOICE_DIR)');
        return;
      }
      const vector = async (key: string) => await speaker.embed(spoken.get(key) ?? new Float32Array(16_000));
      const heartA = await vector('heart0');
      const heartB = await vector('heart1');
      const heartC = await vector('heart2');
      const adam = await vector('adam0');
      const michael = await vector('michael0');
      const same = [cosine(heartA, heartB), cosine(heartA, heartC), cosine(heartB, heartC)];
      const other = [cosine(heartA, adam), cosine(heartB, adam), cosine(heartA, michael), cosine(adam, michael)];
      console.log(
        `cosine, two clips of ONE voice (af_heart): ${same.map(v => v.toFixed(3)).join(', ')}\ncosine, two DIFFERENT voices: ${other.map(v => v.toFixed(3)).join(', ')}`,
      );
      expect(Math.min(...same)).toBeGreaterThan(Math.max(...other));
    } finally {
      await speaker.unload();
    }
  }, 300_000);
});
