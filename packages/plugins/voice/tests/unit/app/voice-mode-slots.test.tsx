import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { VoiceModeSettings } from '../../../app/features/settings/voice-mode-settings.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { IDLE, type ReadAloudController } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { MicSource } from '../../../app/lib/stream/voice-stream.ts';
import {
  type PanelSlotProps,
  createSlotRegistry,
  voiceModeSettingsRows,
  voiceModeSlots,
} from '../../../app/lib/voice-mode/slots.tsx';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** The seams V-0 lays in voice mode's screens: empty by default, filled by registering a component, never by editing the screen. */

let mounted: Mounted | null = null;
const undo: (() => void)[] = [];
afterEach(async () => {
  for (const off of undo.splice(0)) off();
  await mounted?.unmount();
  mounted = null;
});

describe('the slot registry', () => {
  test('is empty by default; registrations draw in order, a repeated id replaces, and removal is exact', () => {
    const registry = createSlotRegistry<{ n: number }>();
    expect(registry.entries()).toEqual([]);
    let told = 0;
    registry.subscribe(() => (told += 1));
    const offB = registry.register('b', () => 'b', 2);
    registry.register('a', () => 'a', 1);
    expect(registry.entries().map(entry => entry.id)).toEqual(['a', 'b']);
    const offB2 = registry.register('b', () => 'b2', 2);
    expect(registry.entries().map(entry => entry.id)).toEqual(['a', 'b']);
    offB(); // the replaced registration's own remover must not remove its replacement
    expect(registry.entries().map(entry => entry.id)).toEqual(['a', 'b']);
    offB2();
    expect(registry.entries().map(entry => entry.id)).toEqual(['a']);
    expect(told).toBe(4);
  });
});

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
    onCut: () => () => undefined,
  } as unknown as ReadAloudController;
  return { client, mic, reader, store: createVoiceModeStore(), listeners: () => listeners };
};

describe('the voice-mode panel slots', () => {
  test('nothing registered: the runner draws nothing at all', async () => {
    const r = rig();
    mounted = await mount(
      <ReadAloudProvider controller={r.reader}>
        <VoiceModeSlot
          client={r.client}
          createMic={() => r.mic}
          fallback={<i />}
          ferretId="f1"
          store={r.store}
          turn={undefined}
        />
      </ReadAloudProvider>,
    );
    await interact(() => r.store.start('f1', 'desk'));
    await interact(() => r.listeners().onOpen?.());
    expect(r.store.get('f1').active).toBe(true);
    // The composer and the empty, zero-height place a not-sent chip would appear in: no panel, no section.
    expect(mounted.container.innerHTML).toBe(
      '<div aria-live="polite" class="fy-voice-chips" data-voice-chips=""></div><i></i>',
    );
  });

  test('banner and notices draw what is registered, in that order and beside the composer, with the stream', async () => {
    const r = rig();
    const seen: PanelSlotProps[] = [];
    undo.push(
      voiceModeSlots.notices.register('below', props => {
        seen.push(props);
        return <b data-fake-slot="below">below {props.ferretId}</b>;
      }),
      voiceModeSlots.banner.register('banner', () => <b data-fake-slot="banner">banner</b>),
    );
    mounted = await mount(
      <ReadAloudProvider controller={r.reader}>
        <VoiceModeSlot
          client={r.client}
          createMic={() => r.mic}
          fallback={<i />}
          ferretId="f1"
          store={r.store}
          turn={undefined}
        />
      </ReadAloudProvider>,
    );
    await interact(() => r.store.start('f1', 'desk'));
    await interact(() => r.listeners().onOpen?.());
    const order = [...mounted.container.children].map(child => child.getAttribute('data-fake-slot') ?? child.tagName);
    expect(order).toEqual(['banner', 'below', 'DIV', 'I']);
    expect(mounted.container.querySelector('[data-fake-slot="below"]')?.textContent).toBe('below f1');
    const last = seen.at(-1);
    expect(last?.machine).toBe('desk');
    expect(last?.stream).not.toBeNull();
    expect(typeof last?.stream?.onSnapshot).toBe('function');
  });
});

describe('the Voice mode settings row slot', () => {
  test('draws a registered row inside the Voice mode group, and nothing when none is', async () => {
    const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
    const tree = (
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined })}>
        <VoiceModeSettings
          connection={daemon}
          createClient={async () => {
            throw new Error('offline');
          }}
        />
      </LiveVoiceSettingsProvider>
    );
    mounted = await mount(tree);
    await interact(() => new Promise(resolve => setTimeout(resolve, 20)));
    expect(mounted.container.querySelector('[data-fake-row]')).toBeNull();
    await interact(() => {
      undo.push(voiceModeSettingsRows.register('fake', () => <div data-fake-row="">a row</div>));
    });
    expect(mounted.container.querySelector('[data-fake-row]')?.textContent).toBe('a row');
  });
});
