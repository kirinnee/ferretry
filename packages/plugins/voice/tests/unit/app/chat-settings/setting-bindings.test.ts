/**
 * Voice's settings as a chat's setting card uses them: over the one store Settings writes, with a preview that speaks at
 * the offered value and changes nothing.
 */
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { voiceSettingBindings } from '../../../../app/features/chat-settings/setting-bindings.ts';
import { LIVE_VOICE_SETTINGS_KEY, LiveVoiceSettingsStore } from '../../../../app/lib/voice-chat/live-settings.ts';
import { createReadAloud } from '../../../../app/lib/voice-chat/read-aloud.ts';
import { createSpeechSynthesisSpeaker } from '../../../../app/lib/voice-chat/speech-synthesis.ts';
import { FakeSynth, FakeUtterance, voice } from '../../../support/app/fake-speech.ts';

const rig = ({ keeps = true, inCall = false }: { readonly keeps?: boolean; readonly inCall?: boolean } = {}) => {
  const synth = new FakeSynth([
    voice('Samantha', 'en-US', { isDefault: true }),
    voice('Google US English', 'en-US', { local: false }),
  ]);
  const controller = createReadAloud({
    speaker: createSpeechSynthesisSpeaker({ synth, createUtterance: text => new FakeUtterance(text) }),
    language: () => 'en-US',
  });
  const stored = new Map<string, string>();
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (!keeps) throw new Error('denied');
      stored.set(key, value);
    },
  };
  const store = new LiveVoiceSettingsStore(storage);
  const bindings = voiceSettingBindings({ store, inCall: () => inCall, reader: () => controller });
  const of = (name: string) => {
    const binding = bindings[name];
    if (binding === undefined) throw new Error(`no binding for ${name}`);
    return binding;
  };
  return { synth, controller, store, storage, stored, of };
};

afterEach(() => jest.useRealTimers());

describe('voiceSettingBindings', () => {
  test('writes the store Settings reads, and hears what Settings writes', () => {
    const { store, of } = rig();
    let told = 0;
    const stop = of('voice.speed').subscribe(() => {
      told += 1;
    });
    of('voice.speed').write('1.4');
    expect(store.get().rate).toBe(1.4);
    store.update({ rate: 0.9 });
    expect(of('voice.speed').read()).toBe('0.9');
    expect(told).toBe(2);
    stop();
    store.update({ rate: 1 });
    expect(told).toBe(2);
  });

  test('says when the browser did not keep it', () => {
    const { of } = rig({ keeps: false });
    of('voice.read-aloud').write('on');
    expect(of('voice.read-aloud').read()).toBe('on');
    expect(of('voice.read-aloud').kept?.()).toBe(false);
  });

  test('a voice is found by its name on this device only; one that sends the text away warns first', () => {
    const binding = rig().of('voice.voice');
    expect(binding.read()).toBe('best');
    expect(binding.resolve?.('samantha')).toBe('uri:Samantha');
    expect(binding.resolve?.('Anna')).toBeUndefined();
    expect(binding.label?.('uri:Samantha')).toBe('Samantha');
    expect(binding.warning?.('uri:Samantha')).toBeUndefined();
    expect(binding.warning?.('uri:Google US English')).toContain('sends text to');
    binding.write('uri:Samantha');
    expect(binding.read()).toBe('uri:Samantha');
    binding.write('best');
    expect(binding.read()).toBe('best');
  });

  test('voices the browser lists late are looked for, never "none"; who listens is told once they are there', () => {
    jest.useFakeTimers();
    const { synth, of } = rig();
    const { voices } = synth;
    synth.voices = [];
    const binding = of('voice.voice');
    let told = 0;
    const stop = binding.subscribe(() => {
      told += 1;
    });
    expect([binding.ready?.(), binding.resolve?.('Samantha')]).toEqual([false, undefined]);
    expect(binding.label?.('uri:Samantha')).not.toContain('uri:');
    jest.advanceTimersByTime(600);
    expect(told).toBe(0);
    synth.voices = voices;
    jest.advanceTimersByTime(300);
    expect(told).toBe(1);
    expect([binding.ready?.(), binding.resolve?.('Samantha')]).toEqual([true, 'uri:Samantha']);
    expect(binding.label?.('uri:Samantha')).toBe('Samantha');
    stop();
  });

  test('a device that has no voice is asked ten times, then it is an answer', () => {
    jest.useFakeTimers();
    const { synth, of } = rig();
    synth.voices = [];
    const binding = of('voice.voice');
    let told = 0;
    const stops = [0, 1].map(() =>
      binding.subscribe(() => {
        told += 1;
      }),
    );
    jest.advanceTimersByTime(2_700);
    expect([binding.ready?.(), told]).toEqual([false, 0]);
    jest.advanceTimersByTime(300);
    expect([binding.ready?.(), told]).toEqual([true, 2]);
    jest.advanceTimersByTime(3_000);
    expect(told).toBe(2);
    for (const stop of stops) stop();
  });

  test('what another tab set while nobody listened here is read before a card is drawn', () => {
    const { storage, of } = rig();
    expect(of('voice.speed').read()).toBe('1.1');
    new LiveVoiceSettingsStore(storage).update({ rate: 1.5 });
    const stop = of('voice.speed').subscribe(() => undefined);
    expect(of('voice.speed').read()).toBe('1.5');
    stop();
  });

  test('a choice the browser refused to store is not lost when a card is drawn again', () => {
    const { stored, of } = rig({ keeps: false });
    stored.set(LIVE_VOICE_SETTINGS_KEY, JSON.stringify({ format: 1, rate: 1.8 }));
    of('voice.speed').write('0.9');
    const stop = of('voice.speed').subscribe(() => undefined);
    expect(of('voice.speed').read()).toBe('0.9');
    stop();
  });

  test('"Hear it" speaks at the offered speed, changes nothing, and says when it is over', () => {
    const { synth, store, of } = rig();
    let ended = 0;
    of('voice.speed')
      .preview?.()
      ?.play('0.8', () => {
        ended += 1;
      });
    expect(synth.spoken.map(each => each.rate)).toEqual([0.8]);
    expect(store.get().rate).toBe(1.1);
    expect(ended).toBe(0);
    synth.play();
    expect(ended).toBe(1);
  });

  test('stopping it silences it, and never a reply that is being read since', () => {
    const { synth, controller, of } = rig();
    const stop = of('voice.speed')
      .preview?.()
      ?.play('0.8', () => undefined);
    controller.read('a-reply', 'The fix is in.', { rate: 1, voiceId: null, maxSeconds: 60 });
    const cancels = synth.cancels;
    stop?.();
    expect(synth.cancels).toBe(cancels);
    expect(controller.getState().key).toBe('a-reply');
  });

  test('there is no preview during a voice call: it would cut in, in another voice', () => {
    expect(rig({ inCall: true }).of('voice.speed').preview?.()).toBeUndefined();
  });
});
