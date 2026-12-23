import { afterEach, describe, expect, test } from 'bun:test';
import { forgetVoiceOutput, unlockVoiceOutput } from '../../../app/lib/stream/media-output.ts';
import {
  holdAudioSession,
  holdMediaSession,
  type MediaSessionLike,
  useBackgroundVoice,
} from '../../../app/lib/voice-mode/background.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { outputRig } from '../../support/app/output-env.ts';

/**
 * V-11 (B-1, B-2): while voice mode is on, the page asks iOS for a play-and-record audio session and shows lock-screen controls (Media
 * Session: title, the ferret, Pause = mute, Play = unmute, Stop = End). Both are feature-detected ports.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  forgetVoiceOutput();
});

describe('the audio session (B-1)', () => {
  test('is set to play-and-record and restored to what it was', () => {
    const nav = { audioSession: { type: 'auto' } };
    const release = holdAudioSession(nav);
    expect(nav.audioSession.type).toBe('play-and-record');
    release();
    expect(nav.audioSession.type).toBe('auto');
  });

  test('a browser without one is left alone', () => {
    expect(() => holdAudioSession({})()).not.toThrow();
  });

  test('a setter that throws is ignored, both ways', () => {
    let calls = 0;
    const nav = {
      audioSession: {
        get type() {
          return 'playback';
        },
        set type(_value: string) {
          calls += 1;
          throw new Error('refused');
        },
      },
    };
    expect(() => holdAudioSession(nav)()).not.toThrow();
    expect(calls).toBe(2);
  });
});

const fakeSession = () => {
  const handlers = new Map<string, (() => void) | null>();
  const session: MediaSessionLike = {
    metadata: null,
    playbackState: 'none',
    setActionHandler: (action, handler) => void handlers.set(action, handler),
  };
  return { session, handlers };
};
class Metadata {
  constructor(readonly init: { title: string; artist: string; album: string }) {}
}

describe('the media session (B-2)', () => {
  const make = () => {
    const f = fakeSession();
    const calls: string[] = [];
    const held = holdMediaSession({ mediaSession: f.session }, Metadata, {
      artist: 'Ms-98',
      mute: () => void calls.push('mute'),
      unmute: () => void calls.push('unmute'),
      end: () => void calls.push('end'),
    });
    return { ...f, calls, held };
  };

  test('says Voice mode, the ferret and Ferretry, and starts playing', () => {
    const { session } = make();
    expect((session.metadata as Metadata).init).toEqual({ title: 'Voice mode', artist: 'Ms-98', album: 'Ferretry' });
    expect(session.playbackState).toBe('playing');
  });

  test('Pause is mute, Play is unmute, Stop is End', () => {
    const { handlers, calls } = make();
    handlers.get('pause')?.();
    handlers.get('play')?.();
    handlers.get('stop')?.();
    expect(calls).toEqual(['mute', 'unmute', 'end']);
  });

  test('the playback state follows mute', () => {
    const { session, held } = make();
    held.setMuted(true);
    expect(session.playbackState).toBe('paused');
    held.setMuted(false);
    expect(session.playbackState).toBe('playing');
  });

  test('a new name changes the words on the lock screen and nothing else', () => {
    const { session, handlers, held } = make();
    held.setMuted(true);
    held.setArtist('Sora');
    expect((session.metadata as Metadata).init).toEqual({ title: 'Voice mode', artist: 'Sora', album: 'Ferretry' });
    expect(session.playbackState).toBe('paused');
    for (const action of ['pause', 'play', 'stop']) expect(handlers.get(action)).not.toBeNull();
  });

  test('everything is cleared on release', () => {
    const { session, handlers, held } = make();
    held.release();
    expect(session.metadata).toBeNull();
    expect(session.playbackState).toBe('none');
    for (const action of ['pause', 'play', 'stop']) expect(handlers.get(action)).toBeNull();
  });

  test('a browser without Media Session, or an action it does not know, does nothing', () => {
    const none = holdMediaSession({}, Metadata, {
      artist: 'x',
      mute: () => undefined,
      unmute: () => undefined,
      end: () => undefined,
    });
    expect(() => {
      none.setMuted(true);
      none.release();
    }).not.toThrow();
    const f = fakeSession();
    f.session.setActionHandler = () => {
      throw new Error('unsupported action');
    };
    const held = holdMediaSession({ mediaSession: f.session }, Metadata, {
      artist: 'x',
      mute: () => undefined,
      unmute: () => undefined,
      end: () => undefined,
    });
    expect(() => held.release()).not.toThrow();
  });

  test('a browser with a session but no Metadata still gets handlers', () => {
    const f = fakeSession();
    holdMediaSession({ mediaSession: f.session }, undefined, {
      artist: 'x',
      mute: () => undefined,
      unmute: () => undefined,
      end: () => undefined,
    });
    expect(f.session.metadata).toBeNull();
    expect(f.handlers.get('stop')).toBeInstanceOf(Function);
  });
});

describe('the hook that holds both while voice mode is on', () => {
  const original = {
    audioSession: Object.getOwnPropertyDescriptor(navigator, 'audioSession'),
    mediaSession: Object.getOwnPropertyDescriptor(navigator, 'mediaSession'),
    metadata: (globalThis as { MediaMetadata?: unknown }).MediaMetadata,
  };
  afterEach(() => {
    for (const key of ['audioSession', 'mediaSession'] as const) {
      const was = original[key];
      if (was === undefined) Reflect.deleteProperty(navigator, key);
      else Object.defineProperty(navigator, key, was);
    }
    (globalThis as { MediaMetadata?: unknown }).MediaMetadata = original.metadata;
  });

  const Probe = ({ store }: { store: ReturnType<typeof createVoiceModeStore> }) => {
    useBackgroundVoice(store, 'f1', 'Ms-98');
    return null;
  };

  test('on: session set, controls shown; Pause mutes the shared session; End releases it all and pauses the audio element', async () => {
    const out = outputRig();
    unlockVoiceOutput(out.environment);
    const audio = { type: 'auto' };
    Object.defineProperty(navigator, 'audioSession', { configurable: true, value: audio });
    const f = fakeSession();
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: f.session });
    (globalThis as { MediaMetadata?: unknown }).MediaMetadata = Metadata;
    const store = createVoiceModeStore();
    mounted = await mount(<Probe store={store} />);
    expect(audio.type).toBe('auto');
    expect(f.session.metadata).toBeNull();
    await interact(() => store.start('f1', 'desk'));
    expect(audio.type).toBe('play-and-record');
    expect((f.session.metadata as Metadata).init.artist).toBe('Ms-98');
    await interact(() => f.handlers.get('pause')?.());
    expect(store.get('f1').muted).toBe(true);
    expect(f.session.playbackState).toBe('paused');
    await interact(() => f.handlers.get('play')?.());
    expect(store.get('f1').muted).toBe(false);
    await interact(() => f.handlers.get('stop')?.());
    expect(store.get('f1').active).toBe(false);
    expect(audio.type).toBe('auto');
    expect(f.session.metadata).toBeNull();
    expect(out.log.pauses).toBe(1);
  });

  test('a browser with neither API runs voice mode as it did', async () => {
    Reflect.deleteProperty(navigator, 'audioSession');
    Reflect.deleteProperty(navigator, 'mediaSession');
    const store = createVoiceModeStore();
    mounted = await mount(<Probe store={store} />);
    await interact(() => store.start('f1', 'desk'));
    await interact(() => store.end('f1'));
    expect(store.get('f1').active).toBe(false);
  });
});

describe('the sound output follows voice mode (V-11 review H2, L4)', () => {
  const Probe = ({ store, id }: { store: ReturnType<typeof createVoiceModeStore>; id: string }) => {
    useBackgroundVoice(store, id, 'Ms-98');
    return null;
  };
  const hide = (state: 'hidden' | 'visible') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  afterEach(() => Reflect.deleteProperty(document, 'visibilityState'));

  test('the page becoming visible plays an element the OS paused; hidden does nothing; End stops listening', async () => {
    const out = outputRig();
    unlockVoiceOutput(out.environment);
    await Promise.resolve();
    const store = createVoiceModeStore();
    mounted = await mount(<Probe id="f1" store={store} />);
    await interact(() => store.start('f1', 'desk'));
    out.element.pause();
    await interact(() => hide('hidden'));
    expect(out.log.plays).toBe(1);
    await interact(() => hide('visible'));
    expect(out.log.plays).toBe(2);
    await interact(() => store.end('f1'));
    await interact(() => hide('visible'));
    expect(out.log.plays).toBe(2);
  });

  test('the lock-screen Play plays the element as well as unmuting', async () => {
    const out = outputRig();
    unlockVoiceOutput(out.environment);
    await Promise.resolve();
    const f = fakeSession();
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: f.session });
    const store = createVoiceModeStore();
    mounted = await mount(<Probe id="f1" store={store} />);
    await interact(() => store.start('f1', 'desk'));
    await interact(() => f.handlers.get('pause')?.());
    out.element.pause();
    await interact(() => f.handlers.get('play')?.());
    expect(store.get('f1').muted).toBe(false);
    expect(out.log.plays).toBe(2);
    Reflect.deleteProperty(navigator, 'mediaSession');
  });

  test('two ferrets in voice mode share the element: the first to End does not silence the second', async () => {
    const out = outputRig();
    unlockVoiceOutput(out.environment);
    const store = createVoiceModeStore();
    mounted = await mount(
      <>
        <Probe id="a" store={store} />
        <Probe id="b" store={store} />
      </>,
    );
    await interact(() => store.start('a', 'desk'));
    await interact(() => store.start('b', 'desk'));
    await interact(() => store.end('a'));
    expect(out.log.pauses).toBe(0);
    await interact(() => store.end('b'));
    expect(out.log.pauses).toBe(1);
  });
});
