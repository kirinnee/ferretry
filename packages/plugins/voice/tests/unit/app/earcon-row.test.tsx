import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { registerEarcons } from '../../../app/features/settings/earcon-row.tsx';
import { VoiceModeSettings } from '../../../app/features/settings/voice-mode-settings.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { IDLE, type ReadAloudController } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { MicSource } from '../../../app/lib/stream/voice-stream.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { forgetVoiceOutput, unlockVoiceOutput } from '../../../app/lib/stream/media-output.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { outputRig } from '../../support/app/output-env.ts';
import { COLD_LINK_CLASS, downUnit } from '../../support/app/stream-wire.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** V-4's Sounds row (this device's switch, on by default) and the listener it hangs on the voice-mode panel. */

let mounted: Mounted | null = null;
const undo: (() => void)[] = [];
afterEach(async () => {
  for (const off of undo.splice(0)) off();
  await mounted?.unmount();
  mounted = null;
});

const memory = () => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
};
const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 20)));

describe('the Sounds row', () => {
  test('is in Voice mode settings, on by default, and turning it off is saved on this device', async () => {
    const storage = memory();
    const store = new LiveVoiceSettingsStore(storage);
    undo.push(registerEarcons(createVoiceModeStore()));
    mounted = await mount(
      <LiveVoiceSettingsProvider store={store}>
        <VoiceModeSettings
          connection={daemon}
          createClient={async () => {
            throw new Error('offline');
          }}
        />
      </LiveVoiceSettingsProvider>,
    );
    await settle();
    const row = mounted.container.querySelector('[data-setting-id="voice-mode-sounds"]') as HTMLElement | null;
    expect(row).not.toBeNull();
    const toggle = row?.querySelector('[role="switch"]') as HTMLElement;
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await interact(() => toggle.click());
    expect(store.get().voiceModeSounds).toBe(false);
    expect(JSON.parse(storage.data.get('fy:voice:live-settings') ?? '{}').voiceModeSounds).toBe(false);
  });
});

describe('the panel listener', () => {
  const rig = () => {
    let listeners!: PluginSocketListeners;
    const socket: PluginSocket = { send: () => undefined, close: () => undefined };
    const client = {
      socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
        listeners = given;
        return socket;
      },
    };
    const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };
    const reader = {
      supported: true,
      getState: () => IDLE,
      subscribe: () => () => undefined,
      attach: () => undefined,
    } as unknown as ReadAloudController;
    return { client, mic, reader, store: createVoiceModeStore(), listeners: () => listeners };
  };

  test('listens while a stream is open and lets go when voice mode ends', async () => {
    const r = rig();
    undo.push(registerEarcons(r.store));
    mounted = await mount(
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(memory())}>
        <ReadAloudProvider controller={r.reader}>
          <VoiceModeSlot
            client={r.client}
            createMic={() => r.mic}
            fallback={<i />}
            ferretId="f1"
            store={r.store}
            turn={undefined}
          />
        </ReadAloudProvider>
      </LiveVoiceSettingsProvider>,
    );
    await interact(() => r.store.start('f1', 'desk'));
    await interact(() => r.listeners().onOpen?.());
    expect(mounted.container.querySelector('[data-voice-mode="on"]')).not.toBeNull();
    // The listener draws nothing of its own.
    expect(mounted.container.querySelector('[data-voice-earcons]')).toBeNull();
    await interact(() => r.store.end('f1'));
    expect(mounted.container.querySelector('[data-voice-mode="on"]')).toBeNull();
  });

  test("V-11: the earcon sounds through the page's one output (the audio element's stream node)", async () => {
    const out = outputRig();
    forgetVoiceOutput();
    unlockVoiceOutput(out.environment);
    const r = rig();
    undo.push(registerEarcons(r.store), forgetVoiceOutput);
    mounted = await mount(
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(memory())}>
        <ReadAloudProvider controller={r.reader}>
          <VoiceModeSlot
            client={r.client}
            createPlayer={() => {
              throw new Error('no reply voice here');
            }}
            createMic={() => r.mic}
            fallback={<i />}
            ferretId="f1"
            store={r.store}
            turn={undefined}
          />
        </ReadAloudProvider>
      </LiveVoiceSettingsProvider>,
    );
    await interact(() => r.store.start('f1', 'desk'));
    await interact(() => r.listeners().onOpen?.());
    await interact(() =>
      r.listeners().onFrame(downUnit({ nonce: 'aaaaaaaaaaaaaaaa', state: 'working', turn: 1 }, [], COLD_LINK_CLASS)),
    );
    expect(out.log.connected).toContain(out.node);
  });
});
