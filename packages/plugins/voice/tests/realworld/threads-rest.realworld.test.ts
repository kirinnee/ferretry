// Realworld: loads the real native library and models (already installed by the other realworld tests) and reads what the host really spends.
import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { SpeechEngine } from '../../daemon/lib/engine/engine.ts';
import type { ReplyThread, SpeechThread } from '../../daemon/lib/engine/ports.ts';
import { replyNativeThreads } from '../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../daemon/lib/reply/engine.ts';
import { DiskFiles, liveHosts, nativeFor, nativeHost } from './disk-files.ts';

/**
 * THE NATIVE ENGINES' WAITING THREADS REST, through the real voice host, and nothing that is heard changes. The reply voice says six made-up
 * sentences, the speech engine writes them down, and a turn of ten seconds is decoded at the speed of speech as the stream does it. Prints one
 * `REST|` line of numbers and one per sentence, so the build before and the build after can stand side by side.
 *
 * It needs the installed files, so it runs only when asked: FY_THREADS_REST_REAL=1, FY_REPLY_VOICE_DIR and FY_VOICE_ENGINE_DIR. Linux only
 * (the host's processor time is read from `/proc`).
 */
const ASKED = process.env.FY_THREADS_REST_REAL === '1' && process.platform === 'linux';
const REPLY_FILES_DIR = process.env.FY_REPLY_VOICE_DIR ?? '';
const SPEECH_FILES_DIR = process.env.FY_VOICE_ENGINE_DIR ?? '';
const RATE = 16_000;
const LINES = [
  'The three tests are green now.',
  'Tonight or Monday? Monday is safer, because nobody works on it then.',
  'There are twenty eight tests, and three of them are still red.',
  'I moved the button to the top and kept the old color.',
  'Please open the second page and read the last line again.',
  'The new list was hard to read in the dark, so I made the letters larger.',
];
const quiet = (): undefined => undefined;
const shared = {
  http: { request: async () => new Response('no', { status: 404 }) },
  clock: { after: () => () => undefined },
  machine: () => 'this box',
  log: { info: quiet, warn: quiet },
};
/** The processor seconds the voice host has used so far (its 14th and 15th fields, in hundredths of a second). */
async function hostSeconds(): Promise<number> {
  const text = await readFile(`/proc/${String(liveHosts()[0])}/stat`, 'utf8');
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  return (Number(fields[11]) + Number(fields[12])) / 100;
}
const middle = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
const short = (value: number): number => Math.round(value * 1000) / 1000;

describe.skipIf(!ASKED)('the waiting threads of the native engines', () => {
  test('rest, and the same words are heard', async () => {
    const native = nativeFor('native');
    const files = { reply: new DiskFiles(REPLY_FILES_DIR), speech: new DiskFiles(SPEECH_FILES_DIR) };
    const reply = new ReplyVoiceEngine({
      ...shared,
      files: files.reply,
      start: () => nativeHost('reply') as ReplyThread,
      // Speaking has its own number of threads, as in the daemon.
      native: { ...native, threads: () => replyNativeThreads(availableParallelism(), process.arch) },
    });
    const speech = new SpeechEngine({
      ...shared,
      files: files.speech,
      start: () => nativeHost('speech') as SpeechThread,
      native,
    });
    await reply.speak(LINES[0] ?? '');
    await speech.transcribe(new Float32Array(RATE));

    const before = await hostSeconds();
    const spoken = [];
    for (const line of LINES) spoken.push(await reply.speak(line));
    const speaking = (await hostSeconds()) - before;
    const seconds = spoken.reduce((sum, each) => sum + each.samples.length, 0) / RATE;
    const firsts: number[] = [];
    for (let run = 0; run < 5; run += 1) firsts.push((await reply.speak(LINES[0] ?? '')).speakMs / 1000);

    const heard: string[] = [];
    for (const each of spoken) heard.push((await speech.transcribe(each.samples)).text);

    const sound = new Float32Array(10 * RATE);
    let at = 0;
    for (const each of spoken) {
      if (at >= sound.length) break;
      sound.set(each.samples.subarray(0, sound.length - at), at);
      at += each.samples.length;
    }
    const start = performance.now();
    const turn = await hostSeconds();
    for (let end = 0.6; end < 10; end += 1.2) {
      await Bun.sleep(Math.max(0, end * 1000 - (performance.now() - start)));
      await speech.transcribe(sound.slice(0, Math.round(end * RATE)));
    }
    await Bun.sleep(Math.max(0, 10_300 - (performance.now() - start)));
    const last = performance.now();
    await speech.transcribe(sound);
    const lastWord = (performance.now() - last) / 1000;
    await Bun.sleep(1500);
    const hearing = (await hostSeconds()) - turn;

    const threads = (await speech.view()).runtime?.threads;
    console.log(
      `REST|${JSON.stringify({ arch: process.arch, threads, hearing10s: short(hearing), lastWordToText: short(lastWord), speakingPerSecond: short(speaking / seconds), firstSixWords: short(middle(firsts)) })}`,
    );
    for (const text of heard) console.log(`REST|${text}`);
    await reply.unload();
    await speech.unload();

    for (const dir of [REPLY_FILES_DIR, SPEECH_FILES_DIR])
      expect(await readFile(join(dir, 'engine-settings'), 'utf8')).toContain('session.intra_op.allow_spinning=0');
    expect(heard).toHaveLength(LINES.length);
    expect(heard[0]?.toLowerCase()).toContain('tests are green now');
  }, 300_000);
});
