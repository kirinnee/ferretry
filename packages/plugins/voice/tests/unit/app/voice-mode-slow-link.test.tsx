import { afterEach, describe, expect, test } from 'bun:test';
import { type LinkMode, type LinkModePort, publishLinkMode } from '@ferretry/plugin-connections/contract';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import type { ReactElement } from 'react';
import { VoiceModeButton } from '../../../app/components/voice-mode-button.tsx';
import { type PhoneSlotProps, VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { MicSource } from '../../../app/lib/stream/voice-stream.ts';
import { IDLE, type ReadAloudController } from '../../../app/lib/voice-chat/read-aloud.ts';
import { slowLinkBanner } from '../../../app/lib/voice-mode/phone-loop.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * High performance mode (a slow link) and voice mode: the speech-engine probe and the machine's ~34 kB/s stream are never made on a
 * slow link (the phone panel still posts its voice entry and renews it), and a link that turns slow mid-call moves the loop to
 * this phone's own speech with the normal close (1000), once the machine's turn in flight has settled (the handoff suite).
 */

let mounted: Mounted | null = null;
let withdraw: (() => void) | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  withdraw?.();
  withdraw = undefined;
});

/** A link mode this suite moves: what Connections publishes in the page. */
const link = (initial: LinkMode) => {
  let mode = initial;
  const listeners = new Set<() => void>();
  const port: LinkModePort = {
    linkMode: () => mode,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  withdraw = publishLinkMode(port);
  return {
    set: async (next: LinkMode): Promise<void> => {
      mode = next;
      await interact(() => {
        for (const listener of [...listeners]) listener();
      });
    },
  };
};

/** A running-ferret stub: counts what the machine is asked and every voice stream opened, and records each close. */
const stub = () => {
  const asked: string[] = [];
  const closes: (number | undefined)[] = [];
  let streams = 0;
  let listeners!: PluginSocketListeners;
  const socket: PluginSocket = { send: () => undefined, close: code => void closes.push(code) };
  const client = {
    call: async (route: string) => {
      asked.push(route);
      return {
        state: 'ready',
        machine: 'desk',
        label: 'Speech is installed on desk',
        sizeBytes: 698_905_830,
        doneBytes: 698_905_830,
        loaded: false,
      };
    },
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      streams += 1;
      listeners = given;
      return socket;
    },
  };
  return { asked, closes, client, streams: () => streams, opened: () => listeners.onOpen?.() };
};

/** Presses the Voice mode button the suite has mounted. */
const tap = async (): Promise<void> => {
  const button = mounted?.container.querySelector<HTMLButtonElement>('[data-voice-mode-start]');
  await interact(() => button?.click());
};

const press = async (r: ReturnType<typeof stub>, store = createVoiceModeStore()) => {
  mounted = await mount(<VoiceModeButton client={r.client as never} ferretId="ferret-1" store={store} />);
  await tap();
  await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
  return store;
};

const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };
const reader = {
  supported: true,
  getState: () => IDLE,
  subscribe: () => () => undefined,
  onCut: () => () => undefined,
} as unknown as ReadAloudController;

const slot = (
  r: ReturnType<typeof stub>,
  store: ReturnType<typeof createVoiceModeStore>,
  phone: boolean,
): ReactElement => (
  <ReadAloudProvider controller={reader}>
    <VoiceModeSlot
      client={r.client as never}
      createMic={() => mic}
      fallback={<textarea data-composer="" />}
      ferretId="ferret-1"
      renderPhone={phone ? (props: PhoneSlotProps) => <p data-phone-banner="">{props.banner}</p> : undefined}
      store={store}
      turn={undefined}
    />
  </ReadAloudProvider>
);
const banner = (): string | null => mounted?.container.querySelector('[data-phone-banner]')?.textContent ?? null;

describe('voice mode on a slow link (high performance mode)', () => {
  test('pressing Voice mode: the speech-engine probe and the voice stream are never made, and it starts on this phone with the slow-link banner', async () => {
    link('saver');
    const r = stub();
    const store = await press(r);
    // The engine probe (GET /v1/voice/engine) and the stream are the machine reads this saves; the phone panel's own voice-entry
    // POST and its renewal still go to the machine (see the handoff suite).
    expect(r.asked).toEqual([]);
    expect(r.streams()).toBe(0);
    expect(store.get('ferret-1')).toMatchObject({ active: true, engine: 'phone', banner: slowLinkBanner });
    expect(slowLinkBanner).toBe("Slow connection: using this phone's speech");
  });

  test('the banner is drawn in the phone panel and no machine stream is ever opened', async () => {
    link('saver');
    const r = stub();
    const store = await press(r);
    await mounted?.unmount();
    mounted = await mount(slot(r, store, true));
    expect(banner()).toBe(slowLinkBanner);
    expect(r.streams()).toBe(0);
  });

  test('the mode turns on mid-call: the machine stream ends with 1000 and the same call carries on on the phone', async () => {
    const mode = link('normal');
    const r = stub();
    const store = createVoiceModeStore();
    mounted = await mount(slot(r, store, true));
    await interact(() => store.start('ferret-1', 'desk'));
    await interact(() => r.opened());
    expect(r.streams()).toBe(1);
    expect(store.get('ferret-1').engine).toBe('machine');
    await mode.set('saver');
    expect(r.closes).toEqual([1000]);
    expect(store.get('ferret-1')).toMatchObject({ active: true, engine: 'phone', banner: slowLinkBanner });
    expect(banner()).toBe(slowLinkBanner);
    expect(r.streams()).toBe(1);
  });

  test('the mode is already on when the machine panel mounts: its stream is never opened', async () => {
    link('saver');
    const r = stub();
    const store = createVoiceModeStore();
    mounted = await mount(slot(r, store, true));
    await interact(() => store.start('ferret-1', 'desk'));
    expect(r.streams()).toBe(0);
    expect(store.get('ferret-1').engine).toBe('phone');
  });

  test('a page with no phone engine to go to stays on the machine and routes round nothing', async () => {
    const mode = link('normal');
    const r = stub();
    const store = createVoiceModeStore();
    mounted = await mount(slot(r, store, false));
    await interact(() => store.start('ferret-1', 'desk'));
    await mode.set('saver');
    expect(r.closes).toEqual([]);
    expect(store.get('ferret-1').engine).toBe('machine');
  });

  test('a normal link is unchanged: the machine is asked and its stream opens', async () => {
    link('normal');
    const r = stub();
    const store = await press(r);
    expect(r.asked).toEqual(['GET /v1/voice/engine']);
    expect(store.get('ferret-1')).toMatchObject({ active: true, engine: 'machine', banner: null });
    await mounted?.unmount();
    mounted = await mount(slot(r, store, true));
    expect(r.streams()).toBe(1);
  });

  test('keeping audio on this phone still says its own reason, even on a slow link', async () => {
    link('saver');
    const r = stub();
    const store = createVoiceModeStore();
    mounted = await mount(
      <VoiceModeButton client={r.client as never} ferretId="ferret-1" keepOnPhone={true} store={store} />,
    );
    await tap();
    expect(store.get('ferret-1').banner).toContain('You chose to keep audio on this phone');
  });
});
