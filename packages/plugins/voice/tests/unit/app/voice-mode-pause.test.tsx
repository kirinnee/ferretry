import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { VoiceModeSettings } from '../../../app/features/settings/voice-mode-settings.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * Settings › Voice › Voice mode › "Pause before sending": a three-way choice from `PAUSE_STYLES`, kept on this device, and the
 * next voice-mode stream carries it as `style` (the machine reads the seconds from the same table).
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const memory = () => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
};
const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 20)));
const offline = async () => {
  throw new Error('offline');
};

describe('Pause before sending', () => {
  test('three plainly labelled choices with Quick (0.6 s) chosen; picking Normal is saved on this device', async () => {
    const storage = memory();
    const store = new LiveVoiceSettingsStore(storage);
    mounted = await mount(
      <LiveVoiceSettingsProvider store={store}>
        <VoiceModeSettings connection={daemon} createClient={offline} />
      </LiveVoiceSettingsProvider>,
    );
    await settle();
    const row = mounted.container.querySelector('[data-setting-id="voice-mode-pause"]') as HTMLElement;
    expect(row.textContent).toContain('Pause before sending');
    const radios = [...row.querySelectorAll('[role="radiogroup"] label')].map(label =>
      label.textContent?.replaceAll('\u00a0', ' '),
    );
    expect(radios).toEqual(['Quick (0.6 s)', 'Normal (1 s)', 'Thinker (1.5 s)']);
    expect((row.querySelector('input[value="quick"]') as HTMLInputElement).checked).toBe(true);
    await interact(() => (row.querySelector('input[value="normal"]') as HTMLInputElement).click());
    expect(store.get().pauseStyle).toBe('normal');
    expect(storage.data.get('fy:voice:live-settings')).toContain('"pauseStyle":"normal"');
  });

  test('the next voice-mode stream start carries the chosen style', async () => {
    const store = new LiveVoiceSettingsStore(memory());
    store.update({ pauseStyle: 'normal' });
    const sent: (string | Uint8Array)[] = [];
    let listeners!: PluginSocketListeners;
    const socket: PluginSocket = { send: frame => void sent.push(frame), close: () => undefined };
    const client = {
      socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
        listeners = given;
        return socket;
      },
    };
    const voice = createVoiceModeStore();
    mounted = await mount(
      <LiveVoiceSettingsProvider store={store}>
        <VoiceModeSlot
          client={client}
          createMic={() => ({
            start: async () => undefined,
            resume: async () => undefined,
            setMuted: () => undefined,
            setLocalOnly: () => undefined,
            stop: () => undefined,
          })}
          fallback={<textarea data-composer="" />}
          ferretId="ferret-1"
          store={voice}
          turn={{ state: 'your-turn', live: true }}
        />
      </LiveVoiceSettingsProvider>,
    );
    await interact(() => voice.start('ferret-1', 'desk'));
    await interact(() => listeners.onOpen?.());
    await settle();
    expect(JSON.parse(sent[0] as string)).toMatchObject({ purpose: 'chat', style: 'normal' });
  });
});
