// Realworld: loads Google's real library and the real 615 MB Parakeet model, and today's real 650 MB sherpa engine. Speed and memory depend on the machine.
import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { bunWorkers } from '../../../../core/kernel/host/adapters/process.ts';
import { startSpeechThread } from '../../daemon/adapters/worker-speech-thread.ts';
import { SpeechEngine } from '../../daemon/lib/engine/engine.ts';
import type { SpeechThread } from '../../daemon/lib/engine/ports.ts';
import { GOOGLE_MODEL, googleTargetFor } from '../../daemon/lib/google/catalog.ts';
import type { GoogleThread } from '../../daemon/lib/google/turns.ts';
import { DiskFiles, liveHosts, nativeFor, nativeHost } from './disk-files.ts';

/**
 * The red/green proof of Google's engine through the machine engine's own entry (load → stream → finish), with the REAL library in
 * its own child process, next to today's engine on the same clips:
 *  - a real clip is streamed in real time, 100 ms at a time, the way the voice stream feeds it; words show while it is spoken,
 *    and the text after the stop (stop → final) is timed and printed beside today's engine decoding the same clip at its stop;
 *  - the child is KILLED in the middle of a turn (what a fault in the library does): this process lives, the turn fails, the next
 *    turn is served by a new child, and after three stops in a row the engine falls back to today's and says so.
 *
 * Needs a folder (FY_GOOGLE_FILES) with one file per pinned role (\`libmediapipe\`, \`google-model\`, \`vad\`, \`ort-wasm\`, and today's
 * \`encoder\`, \`decoder\`, \`joiner\`, \`tokens\` and the native addon's three files), and FY_NATIVE_LD naming the folders of a C++ runtime and
 * libglvnd (\`libEGL.so.1\`, \`libGLESv2.so.2\`) for a bare shell. Without them the test says so and skips: a 1.3 GB download is not
 * something a test run does by itself.
 */
const FILES = process.env.FY_GOOGLE_FILES;
const CLIPS = process.env.FY_GOOGLE_CLIPS ?? '/tmp/f6418-u0/corpus';

const after = (delay: number | { valueOf(): number }, fn: () => void) => {
  const timer = setTimeout(fn, Number(delay));
  return () => clearTimeout(timer);
};
const clock = { after: after as never };

function samplesOf(wav: Uint8Array): Float32Array {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const at = Buffer.from(wav).indexOf('data') + 8;
  return Float32Array.from(
    { length: (wav.byteLength - at) >> 1 },
    (_, index) => view.getInt16(at + index * 2, true) / 32768,
  );
}
const plain = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9 ]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

function engineOf(options: { google: boolean }): SpeechEngine {
  const target = googleTargetFor(process.platform, process.arch);
  return new SpeechEngine({
    http: { request: async () => new Response('no network in this test', { status: 503 }) },
    files: new DiskFiles(FILES as string),
    clock,
    machine: () => 'this box',
    native: nativeFor(undefined),
    ...(options.google
      ? {
          google: { target, model: GOOGLE_MODEL, platform: `${process.platform}-${process.arch}` },
          startGoogle: () => nativeHost('google') as GoogleThread,
        }
      : {}),
    start: kind =>
      kind === 'native' ? (nativeHost('speech') as SpeechThread) : startSpeechThread(bunWorkers(), clock),
    availableMemory: () => undefined,
    log: { info: () => undefined, warn: (message, fields) => console.log(message, fields ?? '') },
  });
}

describe.skipIf(FILES === undefined)("Google's speech engine, with the real library and model", () => {
  test("a real clip streamed in real time: words while it is spoken, and the text right after the stop, beside today's engine", async () => {
    const google = engineOf({ google: true });
    const today = engineOf({ google: false });
    try {
      expect((await google.view()).state).toBe('ready');
      expect((await google.view()).runtime?.kind).toBe('google');
      expect((await today.view()).runtime?.kind).toBe('native');
      const rows: unknown[] = [];
      for (const id of ['61-70968-0000', '1320-122612-0000', '260-123286-0000']) {
        const clip = samplesOf(new Uint8Array(await readFile(`${CLIPS}/${id}.wav`)));
        const turn = await google.openTurn();
        const began = performance.now();
        let firstWordMs: number | undefined;
        let interim = '';
        for (let at = 0; at < clip.length; at += 1_600) {
          const due = began + ((at + 1_600) / 16_000) * 1000;
          await Bun.sleep(Math.max(0, due - performance.now()));
          const words = await turn.push(clip.slice(at, at + 1_600));
          if (words !== undefined) {
            interim = words;
            firstWordMs ??= performance.now() - began;
          }
        }
        const stopped = performance.now();
        const final = await turn.finish();
        const stopToFinalMs = performance.now() - stopped;
        const sherpa = await today.transcribe(clip);
        rows.push({
          id,
          audioMs: Math.round(clip.length / 16),
          googleFirstWordMs: Math.round(firstWordMs ?? -1),
          googleStopToFinalMs: Math.round(stopToFinalMs),
          todayDecodeAtStopMs: Math.round(sherpa.decodeMs),
          google: final.text,
          today: sherpa.text,
        });
        expect(firstWordMs).toBeDefined();
        expect(interim).not.toBe('');
        expect(plain(final.text).split(' ').length).toBeGreaterThan(5);
        // The text after the stop is what makes this fast: well under the 1.56 s today's engine took on the same machine in the U0 comparison.
        expect(stopToFinalMs).toBeLessThan(1_000);
      }
      console.log(JSON.stringify(rows, null, 1));
      expect(plain((rows[2] as { google: string }).google)).toBe(
        'saturday august fifteenth the sea unbroken all round no land in sight',
      );
    } finally {
      await google.unload();
      await today.unload();
    }
  }, 180_000);

  test("a fault in the library ends the child, not this process: the turn fails, the next is served by a new child, and three stops fall back to today's engine", async () => {
    const engine = engineOf({ google: true });
    const clip = samplesOf(new Uint8Array(await readFile(`${CLIPS}/260-123286-0000.wav`)));
    try {
      const stops: unknown[] = [];
      for (let stop = 0; stop < 3; stop += 1) {
        const turn = await engine.openTurn();
        await turn.push(clip.slice(0, 16_000));
        const before = liveHosts();
        for (const pid of before) process.kill(pid, 'SIGKILL'); // what a fault in the library does to its process
        stops.push(
          await turn.push(clip.slice(16_000, 32_000)).then(
            () => 'answered',
            error => (error as Error).name,
          ),
        );
      }
      expect(stops).toEqual(['ChildStopped', 'ChildStopped', 'ChildStopped']);
      const view = await engine.view();
      expect(view.runtime).toMatchObject({ kind: 'native' });
      expect(view.runtime?.sentence).toContain('it stopped 3 times in a row');
      // Voice mode still works: today's engine decodes the clip.
      expect(plain((await engine.transcribe(clip)).text)).toBe(
        'saturday august fifteenth the sea unbroken all round no land in sight',
      );
    } finally {
      await engine.unload();
    }
  }, 180_000);
});
