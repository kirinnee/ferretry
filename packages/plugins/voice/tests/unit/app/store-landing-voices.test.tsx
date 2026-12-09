import { describe, expect, it } from 'bun:test';
import { OnDeviceVoice } from '../../../app/lib/stt/on-device-voice.ts';
import { OnDeviceVoices } from '../../../app/lib/stt/on-device-voices.ts';
import { PARAKEET_TDT_110M_MODEL } from '../../../app/lib/stt/sherpa-models.ts';
import { createVoiceStore } from '../../../app/lib/voice-store.tsx';

describe('the voice store’s on-device voices', () => {
  it('lists only the injected voices when a suite supplies a registry', () => {
    const voice = new OnDeviceVoice({
      model: PARAKEET_TDT_110M_MODEL,
      support: { available: false },
      store: null,
      openSession: null,
    });
    const voices = new OnDeviceVoices([voice]);

    const store = createVoiceStore({ voices });

    expect(store.voices).toBe(voices);
    expect(store.voices.list()).toEqual([voice]);
    expect(store.voices.get(voice.model.id)).toBe(voice);
  });
});

describe('the voice store in a browser whose storage accessor throws', () => {
  it('opens without a settings store behind it', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('denied');
      },
    });
    try {
      expect(() => createVoiceStore()).not.toThrow();
    } finally {
      if (original === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
      else Object.defineProperty(globalThis, 'localStorage', original);
    }
  });
});
