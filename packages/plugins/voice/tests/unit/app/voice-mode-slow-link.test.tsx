import { afterEach, describe, expect, test } from 'bun:test';
import { type LinkMode, type LinkModePort, publishLinkMode } from '@ferretry/plugin-connections/contract';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import type { ReactElement } from 'react';
import { VoiceModeButton } from '../../../app/components/voice-mode-button.tsx';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { MicSource } from '../../../app/lib/stream/voice-stream.ts';
import { IDLE, type ReadAloudController } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * High performance mode (a slow link) and voice mode (r11 S3, owner 2026-12-12: voice mode is machine-only): a slow link
 * NEVER hands the loop to this phone's own speech. The machine is still asked, its stream still opens (in class A, the
 * smallest unit), and a link that turns slow mid-call changes nothing about the stream that is already open.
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
  const starts: Record<string, unknown>[] = [];
  let streams = 0;
  let listeners!: PluginSocketListeners;
  const socket: PluginSocket = {
    send: frame => {
      if (typeof frame === 'string' && frame.startsWith('{"t":"start"')) starts.push(JSON.parse(frame));
    },
    close: code => void closes.push(code),
  };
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
  return { asked, closes, starts, client, streams: () => streams, opened: () => listeners.onOpen?.() };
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
  attach: () => undefined,
} as unknown as ReadAloudController;

const slot = (r: ReturnType<typeof stub>, store: ReturnType<typeof createVoiceModeStore>): ReactElement => (
  <ReadAloudProvider controller={reader}>
    <VoiceModeSlot
      client={r.client as never}
      createMic={() => mic}
      fallback={<textarea data-composer="" />}
      ferretId="ferret-1"
      store={store}
      turn={undefined}
    />
  </ReadAloudProvider>
);

/** The start record the stub's stream was sent, as the machine reads it. */
const startsOf = (r: ReturnType<typeof stub>): Record<string, unknown>[] => r.starts;

describe('voice mode on a slow link (high performance mode) stays on the machine', () => {
  test('pressing Voice mode: the machine is asked, and voice mode starts on it with no phone banner or engine', async () => {
    link('saver');
    const r = stub();
    const store = await press(r);
    expect(r.asked).toEqual(['GET /v1/ferrets/:ferretId', 'GET /v1/voice/engine', 'GET /v1/config/file']);
    const state = store.get('ferret-1');
    expect(state).toMatchObject({ active: true, machine: 'desk', notice: null });
    expect('engine' in state).toBe(false);
    expect('banner' in state).toBe(false);
  });

  test('its stream opens clean, a detector-chosen slow link included (no setting of the person is a way to force class A), and stays on the machine (review 4015, round 1)', async () => {
    link('saver');
    const r = stub();
    const store = await press(r);
    await mounted?.unmount();
    mounted = await mount(slot(r, store));
    await interact(() => r.opened());
    expect(r.streams()).toBe(1);
    expect(startsOf(r)[0]).toMatchObject({ class: 'clean', purpose: 'chat' });
  });

  test('the mode turns on mid-call: the open stream is left alone (no close, no hand-off, no second stream)', async () => {
    const mode = link('normal');
    const r = stub();
    const store = createVoiceModeStore();
    mounted = await mount(slot(r, store));
    await interact(() => store.start('ferret-1', 'desk'));
    await interact(() => r.opened());
    expect(r.streams()).toBe(1);
    await mode.set('saver');
    await interact(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(r.closes).toEqual([]);
    expect(r.streams()).toBe(1);
    expect(store.get('ferret-1')).toMatchObject({ active: true, machine: 'desk', notice: null });
  });

  test('the mode is already on when the panel mounts: the stream still opens (nothing is routed round it)', async () => {
    link('saver');
    const r = stub();
    const store = createVoiceModeStore();
    mounted = await mount(slot(r, store));
    await interact(() => store.start('ferret-1', 'desk'));
    expect(r.streams()).toBe(1);
  });
});
