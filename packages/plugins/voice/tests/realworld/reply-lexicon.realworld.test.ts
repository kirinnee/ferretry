// Realworld: the real Kokoro reply voice speaks words its pinned lexicon lacks, and the real Parakeet speech engine hears them.
import type { ReplyThread, SpeechThread } from '../../daemon/lib/engine/ports.ts';
import { describe, expect, test } from 'bun:test';
import { SpeechEngine } from '../../daemon/lib/engine/engine.ts';
import { REPLY_FILES } from '../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../daemon/lib/reply/engine.ts';
import { DiskFiles, nativeFor, nativeHost } from './disk-files.ts';

/**
 * RED/GREEN for "Kokoro never skips a word": before, "I opened a pull request and refactored the repos" was spoken without
 * "opened", "refactored" and "repos" (sherpa logged `OOV word skipped`); now the speech engine, listening to the audio,
 * writes those words down.
 *
 * Needs the real files already installed: FY_REPLY_VOICE_DIR (Kokoro; e.g. ~/.ferretry5/state/voice/models/kokoro-82m-int8) and
 * FY_VOICE_ENGINE_DIR (Parakeet). Without them the test skips: neither is a download a test run makes by itself.
 */
const REPLY_DIR = process.env.FY_REPLY_VOICE_DIR;
const SPEECH_DIR = process.env.FY_VOICE_ENGINE_DIR;
const LINE = 'I opened a pull request and refactored the repos.';
const quiet = { info: () => undefined, warn: () => undefined };

describe.skipIf(REPLY_DIR === undefined || SPEECH_DIR === undefined)('the reply voice and the lexicon it lacks', () => {
  test('a spoken line keeps opened, refactored and repos, and the speech engine hears them', async () => {
    const reply = new ReplyVoiceEngine({
      native: nativeFor(process.env.FY_REPLY_ENGINE),
      http: { request: async (url, init) => await fetch(url, init) },
      files: new DiskFiles(REPLY_DIR as string),
      clock: { after: () => () => undefined },
      machine: () => 'this box',
      start: () => nativeHost('reply') as ReplyThread,
      log: quiet,
      catalog: REPLY_FILES,
    });
    const speech = new SpeechEngine({
      http: { request: async url => await fetch(url, { redirect: 'manual' }) },
      files: new DiskFiles(SPEECH_DIR as string),
      native: nativeFor(process.env.FY_STT_ENGINE),
      clock: { after: () => () => undefined },
      machine: () => 'this box',
      start: () => nativeHost('speech') as SpeechThread,
      log: quiet,
    });
    try {
      await reply.install();
      await reply.settled();
      expect((await reply.view()).state).toBe('ready');
      await speech.install();
      await speech.settled();
      expect((await speech.view()).state).toBe('ready');

      const spoken = await reply.speak(LINE);
      const heard = (await speech.transcribe(spoken.samples)).text.toLowerCase().replace(/[^a-z ]/gu, '');
      console.log('heard:', heard);
      for (const word of ['opened', 'refactored', 'repos']) expect(heard).toContain(word);
    } finally {
      await reply.unload();
      await speech.unload();
    }
  }, 600_000);
});
