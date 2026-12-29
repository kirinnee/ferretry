import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_LIVE_VOICE_SETTINGS,
  LIVE_VOICE_SETTINGS_KEY,
  type LiveVoiceSettings,
  LiveVoiceSettingsStore,
  MAX_VOICE_ID_CHARS,
  normaliseLiveVoiceSettings,
  parseLiveVoiceSettings,
  READING_LENGTH_OPTIONS,
  readOptionsOf,
  withAnyway,
} from '../../../app/lib/voice-chat/live-settings.ts';

const memory = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
};

describe('defaults', () => {
  test("Auto-read is OFF; rate 1.1; 60 seconds; the last message of the turn; the device's best voice", () => {
    expect(DEFAULT_LIVE_VOICE_SETTINGS).toEqual({
      format: 1,
      autoRead: false,
      readAloudButton: false,
      voiceId: null,
      rate: 1.1,
      maxSeconds: 60,
      voiceModeSounds: true,
      speakProgress: false,
      replyOnPhone: false,
      anywayOn: [],
      pauseStyle: 'quick',
      replyRoute: 'direct',
      lockToMyVoice: false,
      lockLevel: 'normal',
      whatToRead: 'last',
    });
    expect(LIVE_VOICE_SETTINGS_KEY).toBe('fy:voice:live-settings');
  });
  test('the length picker runs from 30 seconds to no limit', () => {
    expect(READING_LENGTH_OPTIONS.map(option => option.seconds)).toEqual([30, 60, 120, 300, null]);
  });
});

describe('parseLiveVoiceSettings: defensive, capped, versioned', () => {
  test('r11 S12: a record stored before the field existed parses with the Read aloud button OFF; a bad value falls back to OFF', () => {
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, autoRead: true })).readAloudButton).toBe(false);
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, readAloudButton: 'yes' })).readAloudButton).toBe(false);
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, readAloudButton: true })).readAloudButton).toBe(true);
  });

  test('the reply audio route is direct unless the record says loopback; anything else falls back to direct', () => {
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1 })).replyRoute).toBe('direct');
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, replyRoute: 'loopback' })).replyRoute).toBe('loopback');
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, replyRoute: 'tunnel' })).replyRoute).toBe('direct');
  });

  test('null, garbage, the wrong shape and an unknown version all give the defaults', () => {
    expect(parseLiveVoiceSettings(null)).toBe(DEFAULT_LIVE_VOICE_SETTINGS);
    expect(parseLiveVoiceSettings('{nope')).toBe(DEFAULT_LIVE_VOICE_SETTINGS);
    expect(parseLiveVoiceSettings('[1]')).toBe(DEFAULT_LIVE_VOICE_SETTINGS);
    expect(parseLiveVoiceSettings('"x"')).toBe(DEFAULT_LIVE_VOICE_SETTINGS);
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 2, autoRead: true }))).toBe(DEFAULT_LIVE_VOICE_SETTINGS);
    expect(parseLiveVoiceSettings(JSON.stringify({ autoRead: true }))).toBe(DEFAULT_LIVE_VOICE_SETTINGS);
  });

  test('a good record round-trips', () => {
    const good = {
      format: 1,
      autoRead: true,
      readAloudButton: true,
      voiceId: 'uri:Samantha',
      rate: 1.5,
      maxSeconds: 120,
      whatToRead: 'every',
      voiceModeSounds: false,
      speakProgress: true,
      replyOnPhone: true,
      anywayOn: ['machine-1'],
      pauseStyle: 'thinker',
      replyRoute: 'loopback',
      lockToMyVoice: true,
      lockLevel: 'strict',
    } satisfies LiveVoiceSettings;
    expect(parseLiveVoiceSettings(JSON.stringify(good))).toEqual(good);
  });

  test('a computer’s voice taken anyway: by its id, once, newest last, and at most 32 are kept', () => {
    expect(withAnyway(['a', 'b'], 'a', true)).toEqual(['b', 'a']);
    expect(withAnyway(['a', 'b'], 'a', false)).toEqual(['b']);
    const many = Array.from({ length: 40 }, (_, at) => `machine-${at}`);
    const kept = parseLiveVoiceSettings(JSON.stringify({ format: 1, anywayOn: many })).anywayOn;
    expect([kept.length, kept.at(-1)]).toEqual([32, 'machine-39']);
    for (const bad of ['machine-1', [7], [''], null])
      expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, anywayOn: bad, rate: 1.5 }))).toMatchObject({
        anywayOn: [],
        rate: 1.5,
      });
  });

  test('the old speakerLock key is ignored: a stored true is OFF now, and a rewrite drops the old key', () => {
    expect(DEFAULT_LIVE_VOICE_SETTINGS.lockToMyVoice).toBe(false);
    const stored = JSON.stringify({ ...DEFAULT_LIVE_VOICE_SETTINGS, speakerLock: true, rate: 1.4 });
    const parsed = parseLiveVoiceSettings(stored);
    expect(parsed.lockToMyVoice).toBe(false);
    expect(parsed.rate).toBe(1.4);
    expect('speakerLock' in parsed).toBe(false);
    const area = memory({ [LIVE_VOICE_SETTINGS_KEY]: stored });
    const store = new LiveVoiceSettingsStore(area);
    expect(store.get().lockToMyVoice).toBe(false);
    store.update({ rate: 1.5 });
    const written = JSON.parse(area.data.get(LIVE_VOICE_SETTINGS_KEY) ?? '{}');
    expect(written.format).toBe(1);
    expect('speakerLock' in written).toBe(false);
    expect(written.lockToMyVoice).toBe(false);
  });

  test('each bad field falls back by itself and the good ones are kept', () => {
    const parsed = parseLiveVoiceSettings(
      JSON.stringify({ format: 1, autoRead: 'yes', voiceId: 7, rate: 'fast', maxSeconds: 'long', whatToRead: 'all' }),
    );
    expect(parsed).toEqual(DEFAULT_LIVE_VOICE_SETTINGS);
    const mixed = parseLiveVoiceSettings(
      JSON.stringify({ format: 1, autoRead: true, rate: 'fast', whatToRead: 'every' }),
    );
    expect(mixed.autoRead).toBe(true);
    expect(mixed.whatToRead).toBe('every');
    expect(mixed.rate).toBe(1.1);
  });

  test('rate is clamped to 0.8 – 4.0', () => {
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, rate: 9 })).rate).toBe(4);
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, rate: 0.1 })).rate).toBe(0.8);
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, rate: -4 })).rate).toBe(0.8);
  });

  test('max length: 30 s up to an hour, null is no limit, absent is a minute, out of range is a minute', () => {
    const seconds = (value: unknown) =>
      parseLiveVoiceSettings(JSON.stringify({ format: 1, maxSeconds: value })).maxSeconds;
    expect(seconds(30)).toBe(30);
    expect(seconds(3600)).toBe(3600);
    expect(seconds(null)).toBeNull();
    expect(seconds(29)).toBe(60);
    expect(seconds(3601)).toBe(60);
    expect(seconds(45.5)).toBe(60);
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1 })).maxSeconds).toBe(60);
  });

  test('the voice id is capped and an empty one means the best voice', () => {
    const id = (value: unknown) => parseLiveVoiceSettings(JSON.stringify({ format: 1, voiceId: value })).voiceId;
    expect(id('x'.repeat(MAX_VOICE_ID_CHARS))).toBe('x'.repeat(MAX_VOICE_ID_CHARS));
    expect(id('x'.repeat(MAX_VOICE_ID_CHARS + 1))).toBeNull();
    expect(id('')).toBeNull();
    expect(id(null)).toBeNull();
  });

  test('"Keep audio on this phone" is gone (r11 S3): a stored value is dropped, never read back', () => {
    expect('voiceModeOnPhone' in DEFAULT_LIVE_VOICE_SETTINGS).toBe(false);
    expect('voiceModeOnPhone' in parseLiveVoiceSettings(JSON.stringify({ format: 1, voiceModeOnPhone: true }))).toBe(
      false,
    );
  });

  test("the phone's own reply voice is off by default, and a bad value falls back to off", () => {
    expect(DEFAULT_LIVE_VOICE_SETTINGS.replyOnPhone).toBe(false);
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, replyOnPhone: true })).replyOnPhone).toBe(true);
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, replyOnPhone: 'yes' })).replyOnPhone).toBe(false);
  });

  test('unknown extra fields are dropped, so nothing hostile is carried along', () => {
    const parsed = parseLiveVoiceSettings(
      JSON.stringify({ format: 1, autoRead: true, token: 'secret', text: 'a reply' }),
    );
    expect(Object.keys(parsed).sort()).toEqual([
      'anywayOn',
      'autoRead',
      'format',
      'lockLevel',
      'lockToMyVoice',
      'maxSeconds',
      'pauseStyle',
      'rate',
      'readAloudButton',
      'replyOnPhone',
      'replyRoute',
      'speakProgress',
      'voiceId',
      'voiceModeSounds',
      'whatToRead',
    ]);
  });

  test('normalise clamps what a caller hands in', () => {
    expect(normaliseLiveVoiceSettings({ ...DEFAULT_LIVE_VOICE_SETTINGS, rate: 50 }).rate).toBe(4);
  });

  test('readOptionsOf is the voice, the rate and the length', () => {
    expect(readOptionsOf({ ...DEFAULT_LIVE_VOICE_SETTINGS, voiceId: 'v', rate: 1.3, maxSeconds: null })).toEqual({
      voiceId: 'v',
      rate: 1.3,
      maxSeconds: null,
    });
  });
});

describe('LiveVoiceSettingsStore', () => {
  test('starts from storage, writes through, and tells subscribers once per real change', () => {
    const storage = memory({ [LIVE_VOICE_SETTINGS_KEY]: JSON.stringify({ format: 1, autoRead: true }) });
    const store = new LiveVoiceSettingsStore(storage);
    expect(store.get().autoRead).toBe(true);
    let calls = 0;
    const off = store.subscribe(() => {
      calls += 1;
    });
    const before = store.get();
    store.update({ rate: 1.6 });
    expect(calls).toBe(1);
    expect(store.get()).not.toBe(before);
    expect(JSON.parse(storage.data.get(LIVE_VOICE_SETTINGS_KEY) ?? '{}')).toMatchObject({ format: 1, rate: 1.6 });
    // A patch that changes nothing keeps the snapshot and tells nobody.
    const same = store.get();
    store.update({ rate: 1.6 });
    expect(store.get()).toBe(same);
    expect(calls).toBe(1);
    off();
    store.update({ rate: 1.2 });
    expect(calls).toBe(1);
  });

  test('an out-of-range patch is normalised before it is stored', () => {
    const storage = memory();
    const store = new LiveVoiceSettingsStore(storage);
    store.update({ rate: 99, maxSeconds: 5 });
    expect(store.get().rate).toBe(4);
    expect(store.get().maxSeconds).toBe(60);
  });

  test('storage that throws or is absent is a normal path: the choice holds in memory and persisted says false', () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    const store = new LiveVoiceSettingsStore(throwing);
    expect(store.get()).toBe(DEFAULT_LIVE_VOICE_SETTINGS);
    store.update({ autoRead: true });
    expect(store.get().autoRead).toBe(true);
    expect(store.persisted).toBe(false);
    expect(store.reload().autoRead).toBe(true);
    const none = new LiveVoiceSettingsStore(null);
    none.update({ autoRead: true });
    expect(none.persisted).toBe(false);
    expect(none.reload().autoRead).toBe(true);
  });

  test("reload picks up another tab's write, and publishes only when something changed", () => {
    const storage = memory();
    const store = new LiveVoiceSettingsStore(storage);
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.reload();
    expect(calls).toBe(0);
    storage.data.set(LIVE_VOICE_SETTINGS_KEY, JSON.stringify({ format: 1, autoRead: true, whatToRead: 'every' }));
    expect(store.reload()).toMatchObject({ autoRead: true, whatToRead: 'every' });
    expect(calls).toBe(1);
  });

  test('a successful write after a refused one reports persisted again', () => {
    let fail = true;
    const storage = {
      getItem: () => null,
      setItem: () => {
        if (fail) throw new Error('quota');
      },
    };
    const store = new LiveVoiceSettingsStore(storage);
    store.update({ autoRead: true });
    expect(store.persisted).toBe(false);
    fail = false;
    store.update({ autoRead: false });
    expect(store.persisted).toBe(true);
  });
});

describe('D2 #8: the stored record carries format 1, never v', () => {
  test('an old `v: 1` record is not read (clean slate) and a write carries `format: 1` only', () => {
    expect(parseLiveVoiceSettings(JSON.stringify({ v: 1, autoRead: true }))).toBe(DEFAULT_LIVE_VOICE_SETTINGS);
    expect(DEFAULT_LIVE_VOICE_SETTINGS.format).toBe(1);
    expect(Object.keys(DEFAULT_LIVE_VOICE_SETTINGS)).not.toContain('v');
  });
});
