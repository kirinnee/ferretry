/**
 * Voice's settings as a chat's setting card uses them: over the one store Settings writes, with a preview that speaks at
 * the offered value and changes nothing.
 */
import { describe, expect, test } from 'bun:test';
import { voiceSettingBindings } from '../../../../app/features/chat-settings/setting-bindings.ts';
import { LiveVoiceSettingsStore } from '../../../../app/lib/voice-chat/live-settings.ts';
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
  const store = new LiveVoiceSettingsStore({
    getItem: () => null,
    setItem: () => {
      if (!keeps) throw new Error('denied');
    },
  });
  const bindings = voiceSettingBindings({ store, inCall: () => inCall, reader: () => controller });
  const of = (name: string) => {
    const binding = bindings[name];
    if (binding === undefined) throw new Error(`no binding for ${name}`);
    return binding;
  };
  return { synth, controller, store, of };
};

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
