// Realworld: the real Kokoro reply voice speaks words its pinned lexicon lacks, and the real Parakeet speech engine hears them.
import type { ReplyThread, SpeechThread } from '../../daemon/lib/engine/ports.ts';
import { describe, expect, test } from 'bun:test';
import { SpeechEngine } from '../../daemon/lib/engine/engine.ts';
import { REPLY_FILES } from '../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../daemon/lib/reply/engine.ts';
import { DiskFiles, nativeFor, nativeHost } from './disk-files.ts';

/**
 * RED/GREEN for "Kokoro never skips a word": before, "I opened a pull request and refactored the repos on Kubernetes" was
 * spoken without "opened", "refactored", "repos" and "Kubernetes" (sherpa logged `OOV word skipped`), and a line of
 * nothing but such words ("Kubernetes" alone) crashed the voice host; now the speech engine, listening to the audio,
 * writes those words down, and a line with nothing Kokoro can say is skipped with the host still alive.
 *
 * Needs the real files already installed: FY_REPLY_VOICE_DIR (Kokoro; e.g. ~/.ferretry5/state/voice/models/kokoro-82m-int8) and
 * FY_VOICE_ENGINE_DIR (Parakeet). Without them the test skips: neither is a download a test run makes by itself.
 */
const REPLY_DIR = process.env.FY_REPLY_VOICE_DIR;
const SPEECH_DIR = process.env.FY_VOICE_ENGINE_DIR;
const LINE = 'I opened a pull request and refactored the repos on Kubernetes.';
/** A line whose only word the lexicon lacks: sherpa alone is left no sound at all, and its addon then crashes (segmentation fault). */
const ALL_UNKNOWN = 'Kubernetes';
const quiet = { info: () => undefined, warn: () => undefined };

describe.skipIf(REPLY_DIR === undefined || SPEECH_DIR === undefined)('the reply voice and the lexicon it lacks', () => {
  test('a spoken line keeps opened, refactored, repos and Kubernetes, the speech engine hears them, and no line crashes the host', async () => {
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
      for (const word of ['opened', 'refactored', 'repos', 'kubernetes']) expect(heard).toContain(word);

      const unknown = await reply.speak(ALL_UNKNOWN);
      expect(unknown.samples.length).toBeGreaterThan(0);
      const heardUnknown = (await speech.transcribe(unknown.samples)).text.toLowerCase().replace(/[^a-z ]/gu, '');
      console.log('heard:', heardUnknown);
      expect(heardUnknown).toContain('kubernetes');

      // Nothing Kokoro has sounds for: no sound, and the host still speaks the next line.
      expect((await reply.speak('日本。')).samples).toHaveLength(0);
      expect((await reply.speak('Done.')).samples.length).toBeGreaterThan(0);
    } finally {
      await reply.unload();
      await speech.unload();
    }
  }, 600_000);
});
