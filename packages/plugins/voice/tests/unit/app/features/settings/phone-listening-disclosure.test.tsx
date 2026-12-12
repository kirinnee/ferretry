/**
 * B5-23 review, block 4: the browser's own speech sends what a person SAYS to the browser's vendor, so the places that choose
 * the phone say it, apart from the reply voice (which only plays sound) and without promising "your voice never leaves this
 * phone" unless an on-device transcriber is the one that listens.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { VoiceModeSettings } from '../../../../../app/features/settings/voice-mode-settings.tsx';
import { LiveVoiceSettingsProvider } from '../../../../../app/hooks/use-live-voice-settings.ts';
import { SttSettingsStore } from '../../../../../app/lib/stt/stt-settings.ts';
import { LiveVoiceSettingsStore } from '../../../../../app/lib/voice-chat/live-settings.ts';
import { StoreProvider } from '../../../../../app/lib/voice-store.tsx';
import { daemonConnection } from '../../../../../app/shell-voice.ts';
import { interact, type Mounted, mount } from '../../../../support/app/dom.ts';

const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 30)));

/** A machine with nothing installed. */
const createClient = async () =>
  ({
    request: async (path: string, schema: { parse: (value: unknown) => unknown }) =>
      schema.parse({
        state: 'not_installed',
        machine: 'Studio Mac',
        label: path,
        sizeBytes: 100,
        doneBytes: 0,
        loaded: false,
      }),
  }) as never;

type G = Record<string, unknown>;
const saved: Record<string, unknown> = {};
const KEYS = ['SpeechRecognition', 'isSecureContext'];
let mounted: Mounted | null = null;

/** This browser can (or cannot) do its own speech recognition. */
const browserSpeech = (available: boolean): void => {
  (globalThis as G).isSecureContext = true;
  (globalThis as G).SpeechRecognition = available ? function Recognition() {} : undefined;
};
beforeEach(() => {
  for (const key of KEYS) saved[key] = (globalThis as G)[key];
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (const key of KEYS) (globalThis as G)[key] = saved[key];
});

const open = async (own?: { readonly installed: boolean }) => {
  const live = new LiveVoiceSettingsStore(null);
  const page = (
    <LiveVoiceSettingsProvider store={live}>
      <VoiceModeSettings connection={daemon} createClient={createClient} />
    </LiveVoiceSettingsProvider>
  );
  if (own === undefined) mounted = await mount(page);
  else {
    const stt = new SttSettingsStore(null);
    stt.update({ enabled: true, engine: 'parakeet-tdt-110m' });
    const voices = { get: () => ({ getSnapshot: () => ({ phase: own.installed ? 'installed' : 'idle' }) }) };
    mounted = await mount(<StoreProvider store={{ stt, voices } as never}>{page}</StoreProvider>);
  }
  await settle();
  const radio = Array.from(mounted.container.querySelectorAll('input[type="radio"]')).find(input =>
    input.closest('label')?.textContent?.includes("Phone's own voice"),
  ) as HTMLInputElement;
  await interact(() => radio.click());
  return live;
};
const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;

describe('choosing the phone: what hears the person is said apart from the reply voice', () => {
  it('shows the vendor disclosure when the browser’s own speech listens (the default with nothing on-device)', async () => {
    browserSpeech(true);
    await open();
    const note = q('[data-voice-phone-listen-note]')?.textContent ?? '';
    expect(note).toContain('Listening is separate from the reply voice');
    expect(note).toContain('sends what you say to its vendor');
    // The reply-voice sentence stays about playback and does not claim anything about the microphone.
    expect(q('[data-voice-phone-note]')?.textContent).not.toContain('microphone');
  });

  it('shows no disclosure when this browser has no speech of its own to send anything', async () => {
    browserSpeech(false);
    await open();
    expect(q('[data-voice-phone-listen-note]')).toBeNull();
  });

  it('shows none when the person’s own on-device engine is installed and is the one that listens', async () => {
    browserSpeech(true);
    await open({ installed: true });
    expect(q('[data-voice-phone-listen-note]')).toBeNull();
  });

  it('shows it again when the chosen on-device engine is NOT installed (the browser would be the fallback)', async () => {
    browserSpeech(true);
    await open({ installed: false });
    expect(q('[data-voice-phone-listen-note]')).not.toBeNull();
  });
});

describe('Keep audio on this phone promises privacy only while an on-device transcriber listens', () => {
  /** The long explanation sits behind the row's (i). */
  const promise = async (): Promise<string> => {
    await interact(() =>
      (q('[data-setting-row="Keep audio on this phone"] [data-setting-info]') as HTMLElement).click(),
    );
    return q('[data-voice-keep-on-phone-promise]')?.textContent ?? '';
  };
  const listens = (): string | null | undefined =>
    q('[data-voice-phone-listens]')?.getAttribute('data-voice-phone-listens');

  it('with the browser’s speech: no "never leaves", and the vendor is named', async () => {
    browserSpeech(true);
    await open();
    expect(listens()).toBe('browser');
    const said = await promise();
    expect(said).not.toContain('never leaves');
    expect(said).toContain('sends what you say to its vendor');
  });

  it('with an installed on-device engine: the promise is kept and said', async () => {
    browserSpeech(true);
    await open({ installed: true });
    expect(listens()).toBe('own');
    expect(await promise()).toContain('Your voice never leaves it');
  });

  it('with nothing that can listen: it says so, and promises nothing', async () => {
    browserSpeech(false);
    await open();
    expect(listens()).toBe('none');
    const said = await promise();
    expect(said).not.toContain('never leaves');
    expect(said).toContain('Nothing on this phone can listen yet');
  });
});
