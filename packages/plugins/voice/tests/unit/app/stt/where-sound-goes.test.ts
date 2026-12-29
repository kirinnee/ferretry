import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { listeningPlace, soundSentences } from '../../../../app/lib/stt/where-sound-goes.ts';

/**
 * A page may never say that a voice stays on the device while the computer (or the browser's vendor) listens. The sentences have one
 * owner; this holds the owner to it, and holds every other file of the app to not saying it.
 */
const STAYS = /never leaves|leaves (this|the|your) (device|phone|page)|stays on (this|the|your) (device|phone)/i;
const HERE = /transcribes on this device|never sends (it|microphone audio|audio)/i;

const APP = join(import.meta.dir, '../../../../app');
const OWNER = 'lib/stt/where-sound-goes.ts';

/** The other sentences of this kind, each true whoever listens, and why. */
const OTHERS: Readonly<Record<string, string>> = {
  'lib/voice-mode/status-sentence.ts': 'said only while the microphone is muted',
  'features/settings/reply-route-row.tsx': 'about how a reply is played',
  'features/settings/elevenlabs-voice.tsx': 'about the text of a reply read by the phone’s own voice',
};

describe('where the sound of a dictation goes', () => {
  it('says for the computer where it goes, on every surface, and never that it stays', () => {
    const said = soundSentences({ by: 'computer', name: 'Studio' });
    expect(said).toEqual({
      tip: 'No speech engine fits this device, so your voice goes to Studio only, encrypted, and is never stored',
      seen: 'No speech engine fits this device. Your voice goes to Studio only, encrypted, and is never stored.',
      aloud:
        'No speech engine fits this device, so your voice goes to Studio only, encrypted end to end, and is never stored.',
      settings:
        'This engine does not fit this device. Dictation here goes to Studio only, encrypted, and is never stored.',
      help: 'No speech engine fits this device. Your voice goes to Studio only, encrypted, and is never stored.',
    });
    for (const sentence of Object.values(said)) {
      expect(sentence).not.toMatch(STAYS);
      expect(sentence).not.toMatch(HERE);
      expect(sentence).toContain('Studio');
    }
  });

  it('promises that it stays only for an engine on this device', () => {
    const engine = soundSentences({ by: 'engine', name: 'Parakeet 110M' });
    expect(engine.seen).toBe('Parakeet 110M transcribes on this device; audio never leaves it.');
    expect(engine.settings).toBe('Parakeet 110M is active: audio never leaves this device.');
    expect(engine.aloud).toMatch(STAYS);
    const browser = soundSentences({ by: 'browser' });
    for (const sentence of Object.values(browser)) expect(sentence).not.toMatch(STAYS);
    expect(browser.aloud).toContain('vendor');
  });

  it('names the place the words are made', () => {
    expect([listeningPlace(null), listeningPlace('Studio')]).toEqual(['this device', 'Studio']);
  });

  it('is said by no other file of the app', async () => {
    const found: string[] = [];
    let read = 0;
    for (const pattern of ['**/*.ts', '**/*.tsx'])
      for await (const file of new Bun.Glob(pattern).scan({ cwd: APP, followSymlinks: false })) {
        read += 1;
        if (file === OWNER || file in OTHERS) continue;
        const lines = (await Bun.file(join(APP, file)).text()).split('\n');
        for (const line of lines)
          if (!/^\s*(\*|\/\/|\/\*|\{\/\*)/.test(line) && (STAYS.test(line) || HERE.test(line)))
            found.push(`${file}: ${line.trim()}`);
      }
    expect(read).toBeGreaterThan(100);
    expect(found).toEqual([]);
  });
});
