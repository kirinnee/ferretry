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
import { PANEL_CLASS, downUnit, micUnit } from '../../support/app/stream-wire.ts';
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
      onCut: () => () => undefined,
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
    expect(r.store.get('f1').active).toBe(true);
    // The listener draws nothing of its own.
    expect(mounted.container.querySelector('[data-voice-earcons]')).toBeNull();
    await interact(() => r.store.end('f1'));
    expect(r.store.get('f1').active).toBe(false);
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
      r.listeners().onFrame(downUnit({ nonce: 'aaaaaaaaaaaaaaaa', state: 'working', turn: 1 }, [], PANEL_CLASS)),
    );
    expect(out.log.connected).toContain(out.node);
  });

  test('"you can talk": once in 10 s however often the call reopens, again after 10 s, and at once in a new call', async () => {
    const out = outputRig();
    forgetVoiceOutput();
    unlockVoiceOutput(out.environment);
    const r = rig();
    let at = 1_000;
    let hear: (() => void) | undefined;
    const createMic = (): MicSource => ({
      start: async onUnit => {
        hear = () => onUnit(micUnit(900));
      },
      setMuted: () => undefined,
      stop: () => undefined,
    });
    undo.push(
      registerEarcons(r.store, () => at),
      forgetVoiceOutput,
    );
    mounted = await mount(
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(memory())}>
        <ReadAloudProvider controller={r.reader}>
          <VoiceModeSlot
            client={r.client}
            createMic={createMic}
            createPlayer={() => {
              throw new Error('no reply voice here');
            }}
            fallback={<i />}
            ferretId="f1"
            reconnectMs={() => 5}
            store={r.store}
            turn={undefined}
          />
        </ReadAloudProvider>
      </LiveVoiceSettingsProvider>,
    );
    const ticks = () => out.log.connected.filter(node => node === out.node).length;
    /** The newest stream is up, the machine listens and the first real sound leaves. */
    const heard = async (): Promise<void> => {
      await interact(() => r.listeners().onOpen?.());
      await interact(() =>
        r.listeners().onFrame(downUnit({ nonce: 'aaaaaaaaaaaaaaaa', state: 'listening' }, [], PANEL_CLASS)),
      );
      await interact(() => hear?.());
    };
    const drop = async (): Promise<void> => {
      await interact(() => r.listeners().onClose('gone', 1011));
      await settle();
    };
    await interact(() => r.store.start('f1', 'desk'));
    const before = ticks();
    await heard();
    const one = ticks() - before;
    expect(one).toBeGreaterThan(0);
    for (const later of [3_000, 6_000]) {
      at = 1_000 + later;
      await drop();
      await heard();
    }
    expect(ticks() - before).toBe(one);
    at = 11_000;
    await drop();
    await heard();
    expect(ticks() - before).toBe(one * 2);
    await interact(() => r.store.end('f1'));
    await interact(() => r.store.start('f1', 'desk'));
    await heard();
    expect(ticks() - before).toBe(one * 3);
  });
});
