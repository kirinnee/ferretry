import { afterEach, describe, expect, test } from 'bun:test';
import { PhoneVoiceHearIt, PHONE_SAMPLE_LINE } from '../../../app/features/settings/phone-voice.tsx';
import { ReplyVoiceSourceRow, type ReplyVoiceSourceState } from '../../../app/features/settings/elevenlabs-voice.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { DEFAULT_REPLY_VOICE_CHOICE } from '../../../app/lib/reply-voice-config.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import type { SpeakerEvent, SpeakerPort, SpeakRequest } from '../../../app/lib/voice-chat/ports.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import type { ReplyProvider } from '../../../contract/index.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';

/** B5-12: the phone's own voice is a choice beside "On this machine" and ElevenLabs, kept on this device. */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const fakeSpeaker = (supported = true) => {
  const spoken: SpeakRequest[] = [];
  let finish: ((event: SpeakerEvent) => void) | undefined;
  let unlocks = 0;
  const speaker: SpeakerPort = {
    supported,
    voices: () => [],
    unlock: () => {
      unlocks += 1;
    },
    speak: (request, onEvent) => {
      spoken.push(request);
      finish = onEvent;
    },
    stop: () => undefined,
  };
  return { speaker, spoken, unlocks: () => unlocks, finish: (event: SpeakerEvent) => finish?.(event) };
};

const source = (provider: ReplyProvider = 'kokoro') => {
  const saved: unknown[] = [];
  const state: ReplyVoiceSourceState = {
    choice: { ...DEFAULT_REPLY_VOICE_CHOICE, provider },
    status: null,
    voices: null,
    busy: null,
    error: null,
    pending: null,
    save: async patch => void saved.push(patch),
    loadVoices: async () => undefined,
  };
  return { state, saved };
};

const mountRow = async (store: LiveVoiceSettingsStore, state: ReplyVoiceSourceState) => {
  mounted = await mount(
    <LiveVoiceSettingsProvider store={store}>
      <ReplyVoiceSourceRow
        state={state}
        machine="desk"
        connection={daemonConnection({ daemonId: 'd', baseUrl: 'https://d.invalid', deviceId: 'x' })}
        speechReady={false}
      />
    </LiveVoiceSettingsProvider>,
  );
};
const radio = (label: string): HTMLInputElement =>
  Array.from(mounted?.container.querySelectorAll('input[type="radio"]') ?? []).find(input =>
    input.closest('label')?.textContent?.includes(label),
  ) as HTMLInputElement;
const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;

describe("the reply voice source offers the phone's own voice", () => {
  test("it is a third choice, named plainly, and the machine's two are still there", async () => {
    const { state } = source();
    await mountRow(new LiveVoiceSettingsStore(null), state);
    const labels = Array.from(mounted?.container.querySelectorAll('[role="radiogroup"] label') ?? []).map(label =>
      label.textContent?.trim(),
    );
    expect(labels).toEqual(['On this machine', "Phone's own voice", 'ElevenLabs']);
  });

  test("RED→GREEN B5-12: choosing it is this device's choice only: nothing is written to the machine's voice.yaml", async () => {
    const { state, saved } = source();
    const store = new LiveVoiceSettingsStore(null);
    await mountRow(store, state);
    await interact(() => radio("Phone's own voice").click());
    expect(store.get().replyOnPhone).toBe(true);
    expect(saved).toEqual([]);
    expect(q('[data-voice-reply-source]')?.getAttribute('data-voice-reply-source')).toBe('phone');
  });

  test('it says nothing is downloaded and the text stays on this device, and offers Hear it', async () => {
    const { state } = source();
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: true });
    await mountRow(store, state);
    expect(q('[data-voice-phone-note]')?.textContent).toContain('Nothing is downloaded');
    expect(q('[data-voice-phone-hear-it]')).not.toBeNull();
    // The ElevenLabs key and voice rows stay out of the way.
    expect(q('[data-voice-eleven-picker]')).toBeNull();
  });

  test("going back to the machine's voice turns the phone's off and writes the provider only when it changes", async () => {
    const { state, saved } = source('kokoro');
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: true });
    await mountRow(store, state);
    await interact(() => radio('On this machine').click());
    expect(store.get().replyOnPhone).toBe(false);
    expect(saved).toEqual([]);
    await interact(() => radio('ElevenLabs').click());
    expect(saved).toEqual([{ provider: 'elevenlabs' }]);
  });
});

describe('Hear it for the phone voice', () => {
  test('it speaks the sample inside the tap, through the device speaker, and says Speaking until it ends', async () => {
    const fake = fakeSpeaker();
    mounted = await mount(<PhoneVoiceHearIt speaker={fake.speaker} />);
    const button = q('[data-voice-phone-hear-it]') as HTMLButtonElement;
    await interact(() => button.click());
    expect(fake.unlocks()).toBe(1);
    expect(fake.spoken).toEqual([{ segments: [PHONE_SAMPLE_LINE], rate: 1 }]);
    expect(button.textContent).toContain('Speaking');
    expect(button.disabled).toBe(true);
    await interact(() => fake.finish({ type: 'end' }));
    expect(button.textContent).toContain('Hear it');
    expect(button.disabled).toBe(false);
  });

  test('a device with no voice says so, plainly, and does not pretend', async () => {
    const fake = fakeSpeaker(false);
    mounted = await mount(<PhoneVoiceHearIt speaker={fake.speaker} />);
    await interact(() => (q('[data-voice-phone-hear-it]') as HTMLButtonElement).click());
    expect(fake.spoken).toEqual([]);
    expect(q('[data-voice-phone-failed]')?.textContent).toContain('This device has no voice to read with');
  });

  test('an error from the speaker is said too', async () => {
    const fake = fakeSpeaker();
    mounted = await mount(<PhoneVoiceHearIt speaker={fake.speaker} />);
    await interact(() => (q('[data-voice-phone-hear-it]') as HTMLButtonElement).click());
    await interact(() => fake.finish({ type: 'error', reason: 'failed' }));
    expect(q('[data-voice-phone-failed]')).not.toBeNull();
  });
});
