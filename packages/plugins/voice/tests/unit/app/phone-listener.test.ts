import { describe, expect, test } from 'bun:test';
import {
  noMachineSpeechBanner,
  nothingCanListenSentence,
  phoneListenerSettings,
  usesBrowserDefault,
} from '../../../app/lib/voice-mode/phone-listener.ts';
import { DEFAULT_STT_SETTINGS, type SttSettings } from '../../../app/lib/stt/stt-settings.ts';

/** B5-26: what listens when voice mode runs on the phone, and whether anything can. */

const settings = (patch: Partial<SttSettings>): SttSettings => ({ ...DEFAULT_STT_SETTINGS, ...patch });
const facts = (browserAvailable: boolean, ready: readonly string[] = []) => ({
  browserAvailable,
  onDeviceReady: (engine: string) => ready.includes(engine),
});

describe('phoneListenerSettings', () => {
  test("the person's own on-device engine listens when its model is installed", () => {
    const own = settings({ enabled: true, engine: 'parakeet-tdt-110m' as SttSettings['engine'] });
    expect(phoneListenerSettings(own, facts(true, ['parakeet-tdt-110m']))).toBe(own);
  });

  test("the person's own browser engine listens when the browser can", () => {
    const own = settings({ enabled: true, engine: 'browser' });
    expect(phoneListenerSettings(own, facts(true))).toBe(own);
  });

  test('RED→GREEN B5-26 (before: unchosen dictation meant Talk had nothing to listen with): with nothing chosen, the browser listens, no download', () => {
    const used = phoneListenerSettings(settings({ enabled: true, engine: null }), facts(true));
    expect(used).toMatchObject({ enabled: true, engine: 'browser' });
  });

  test('dictation switched off still lets Talk listen through the browser', () => {
    expect(phoneListenerSettings(settings({ enabled: false, engine: null }), facts(true))).toMatchObject({
      enabled: true,
      engine: 'browser',
    });
  });

  test('an on-device engine whose model is not installed falls back to the browser', () => {
    const own = settings({ enabled: true, engine: 'parakeet-tdt-110m' as SttSettings['engine'] });
    expect(phoneListenerSettings(own, facts(true, []))).toMatchObject({ engine: 'browser' });
  });

  test('nothing to listen with is null, never a silent loop', () => {
    expect(phoneListenerSettings(settings({ enabled: true, engine: null }), facts(false))).toBeNull();
    expect(
      phoneListenerSettings(
        settings({ enabled: true, engine: 'parakeet-tdt-110m' as SttSettings['engine'] }),
        facts(false),
      ),
    ).toBeNull();
    expect(phoneListenerSettings(settings({ enabled: true, engine: 'browser' }), facts(false))).toBeNull();
  });
});

describe('the sentences', () => {
  test("the browser default says where the audio may go; the person's own engine does not", () => {
    expect(noMachineSpeechBanner('desk', true)).toContain("Your browser's speech may send what you say to its maker.");
    expect(noMachineSpeechBanner('desk', false)).not.toContain('maker');
    expect(noMachineSpeechBanner('desk', false)).toContain('Settings › Voice mode');
  });

  test('the browser default is told apart from the engine the person chose', () => {
    const own = settings({ enabled: true, engine: 'browser' });
    expect(usesBrowserDefault(own, own)).toBe(false);
    const used = settings({ enabled: true, engine: 'browser' });
    expect(usesBrowserDefault(settings({ enabled: false, engine: null }), used)).toBe(true);
  });

  test('nothing can listen: the sentence names the machine', () => {
    expect(nothingCanListenSentence('desk')).toBe(
      'Voice mode cannot listen yet: desk has no speech installed, and this browser has none of its own.',
    );
  });
});
