import { afterEach, describe, expect, test } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing';
import type { PluginSocketListeners } from '@ferretry/kernel/manifest';
import { VoiceModeButton } from '../../../app/components/voice-mode-button.tsx';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { CallBar } from '../../../app/features/call/call-bar.tsx';
import { createCallBoard } from '../../../app/features/call/call-board.ts';
import { TalkToTest } from '../../../app/features/settings/talk-to-test.tsx';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { MicSource, MicUnit, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import type { SpeakerPort } from '../../../app/lib/voice-chat/ports.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { pageClock } from '../../support/app/page-clock.ts';
import { downUnit, micUnit, sentUnit } from '../../support/app/stream-wire.ts';

/**
 * "LISTENING" IS SAID ONLY WHEN THE PERSON CAN BE HEARD. The machine is ready before the microphone is (permission, the sound route, the
 * encoder), and nothing said in between is kept. So every place that says "Listening" waits for the first unit of real sound to leave the
 * page, on every stream the call opens, and after Unmute.
 */
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const device: SpeakerPort = {
  supported: true,
  voices: () => [],
  unlock: () => undefined,
  speak: () => undefined,
  stop: () => undefined,
};
const reader = createReadAloud({ speaker: device, language: () => 'en-US' });
const player: ReplyPlayer = {
  position: () => undefined,
  play: () => undefined,
  stop: () => undefined,
  remainingMs: () => 0,
  close: () => undefined,
};
const { wait } = pageClock();
const until = async (condition: () => boolean, what: string): Promise<void> => {
  for (let tries = 0; tries < 200; tries += 1) {
    if (condition()) return;
    await wait(25);
  }
  throw new Error(`timed out waiting for ${what}`);
};

/** A machine that is ready at once, and a microphone whose units the suite sends by hand. */
const rig = () => {
  const streams: { listeners: PluginSocketListeners; linkClass: 'a' | 'clean'; units: Uint8Array[] }[] = [];
  const mics: { onUnit?: (unit: MicUnit) => void; muted: boolean }[] = [];
  const client = {
    call: async () => ({ state: 'ready', machine: 'desk', label: 'Speech', sizeBytes: 1, doneBytes: 1, loaded: true }),
    socket: (_route: string, _params: unknown, listeners: PluginSocketListeners) => {
      const stream = { listeners, linkClass: 'clean' as 'a' | 'clean', units: [] as Uint8Array[] };
      streams.push(stream);
      return {
        send: (frame: string | Uint8Array) => {
          if (typeof frame !== 'string') stream.units.push(frame);
          else if (frame.startsWith('{"t":"start"')) stream.linkClass = JSON.parse(frame).class;
        },
        close: () => undefined,
      };
    },
  };
  const createMic = (): MicSource => {
    const mic: (typeof mics)[number] = { muted: false };
    mics.push(mic);
    return {
      start: async onUnit => {
        mic.onUnit = onUnit;
      },
      // As the real one: Mute makes silence where the sound is captured, and says so.
      setMuted: muted => {
        mic.muted = muted;
      },
      setLocalOnly: () => undefined,
      stop: () => undefined,
    };
  };
  const newest = () => streams.at(-1);
  return {
    client,
    createMic,
    streams,
    /** The machine says it is listening. */
    ready: () =>
      interact(() => newest()?.listeners.onFrame?.(downUnit({ state: 'listening' }, [], newest()?.linkClass))),
    open: () => interact(() => newest()?.listeners.onOpen?.()),
    close: (code: number) => interact(() => newest()?.listeners.onClose('gone', code)),
    /** One 40 ms unit of the newest microphone. */
    unit: () =>
      interact(() => {
        const mic = mics.at(-1);
        mic?.onUnit?.(mic.muted ? { ...micUnit(0), silent: true } : micUnit(900));
      }),
    /** A unit made of silence by Mute, whatever the microphone is now. */
    silentUnit: () => interact(() => mics.at(-1)?.onUnit?.({ ...micUnit(0), silent: true })),
    /** Under the phone's own voice: silence is sent, the page hears the person. */
    localUnit: () => interact(() => mics.at(-1)?.onUnit?.({ ...micUnit(0), local: micUnit(900).samples })),
    /** What the newest stream told the machine about Mute. */
    controls: () => newest()?.units.map(unit => sentUnit(unit, newest()?.linkClass).control) ?? [],
  };
};

/** The call with every place that says what it is doing: the Talk button and the call bar. */
const call = async (r: ReturnType<typeof rig>) => {
  const store = createVoiceModeStore();
  const board = createCallBoard(store);
  mounted = await mount(
    <RouterProvider>
      <ScreenHrefProvider href={() => '/x'}>
        <ReadAloudProvider controller={reader}>
          <CallBar board={board} call={{ ferretId: 'f1', daemon: 'desk', client: {} as never }} />
          <VoiceModeButton client={r.client as never} createPlayer={() => player} ferretId="f1" store={store} />
          <VoiceModeSlot
            client={r.client as never}
            createMic={r.createMic}
            createPlayer={() => player}
            fallback={<textarea />}
            ferretId="f1"
            reconnectMs={() => 20}
            store={store}
            turn={undefined}
          />
        </ReadAloudProvider>
      </ScreenHrefProvider>
    </RouterProvider>,
  );
  await interact(() => store.start('f1', 'desk'));
  await until(() => r.streams.length === 1, 'the first stream');
  const text = (selector: string): string => mounted?.container.querySelector(selector)?.textContent ?? '';
  return {
    store,
    says: () => ({
      bar: text('.fy-call-bar__state'),
      spoken: text('[data-voice-mode-status]'),
      button: store.get('f1').status.sentence,
    }),
  };
};

const LISTENING = { bar: 'Listening', spoken: 'Listening.', button: 'Listening. Just talk.' };
const STARTING = {
  bar: 'Starting',
  spoken: 'Starting.',
  button: 'Starting the microphone. Allow it if your browser asks.',
};
const MUTED = {
  bar: 'Muted',
  spoken: 'Microphone is off.',
  button: 'Muted. Nothing you say leaves this device.',
};

describe('a call says "Listening" only once the person can be heard', () => {
  test('the machine is ready first: Starting, until the first unit of real sound has left the page', async () => {
    const r = rig();
    const c = await call(r);
    expect(c.says()).toEqual(STARTING);
    await r.open();
    await r.ready();
    expect(c.says()).toEqual(STARTING);
    await r.unit();
    expect(c.says()).toEqual(LISTENING);
  });

  test('the microphone is ready first: the machine is still loading, and nothing says Listening', async () => {
    const r = rig();
    const c = await call(r);
    await r.open();
    await r.unit();
    expect(c.says()).toEqual({ bar: 'Connecting', spoken: 'Starting.', button: 'Loading speech on desk…' });
    await r.ready();
    expect(c.says()).toEqual(LISTENING);
  });

  test('a stream opened again has a new microphone: Starting again, until that one is heard', async () => {
    const r = rig();
    const c = await call(r);
    await r.open();
    await r.ready();
    await r.unit();
    await r.close(1011);
    expect(c.says().bar).toBe('Reconnecting');
    expect(c.says().spoken).toBe('Starting.');
    await until(() => r.streams.length === 2, 'the second stream');
    await r.open();
    await r.ready();
    expect(c.says()).toEqual(STARTING);
    await r.unit();
    expect(c.says()).toEqual(LISTENING);
  });

  test('Unmute: Muted stays until the first unit of real sound, then Listening, with no word between', async () => {
    const r = rig();
    const c = await call(r);
    await r.open();
    await r.ready();
    await r.unit();
    await interact(() => c.store.setMuted('f1', true));
    await r.unit();
    expect(c.says()).toEqual(MUTED);
    await interact(() => c.store.setMuted('f1', false));
    expect(c.says()).toEqual(MUTED);
    // The first block after Unmute may hold what was captured while muted: it goes as silence, and is not "heard".
    await r.silentUnit();
    expect(c.says()).toEqual(MUTED);
    await r.unit();
    expect(c.says()).toEqual(LISTENING);
  });

  test('muted before the microphone was open, then unmuted: never Listening before real sound', async () => {
    const r = rig();
    const c = await call(r);
    await interact(() => c.store.setMuted('f1', true));
    await r.open();
    await r.ready();
    await r.unit();
    expect(c.says()).toEqual(MUTED);
    await interact(() => c.store.setMuted('f1', false));
    expect(c.says().bar).not.toBe('Listening');
    await r.unit();
    expect(c.says()).toEqual(LISTENING);
  });

  test("under the phone's own voice the page hears the person though silence is sent: that is Listening", async () => {
    const r = rig();
    const c = await call(r);
    await r.open();
    await r.ready();
    await r.localUnit();
    expect(c.says()).toEqual(LISTENING);
  });
});

describe('Mute is kept when the stream is opened again', () => {
  test('the new stream starts muted: the screen says Muted, and no real sound leaves the page', async () => {
    const r = rig();
    const c = await call(r);
    await r.open();
    await r.ready();
    await r.unit();
    await interact(() => c.store.setMuted('f1', true));
    await r.unit();
    await r.close(1011);
    await until(() => r.streams.length === 2, 'the second stream');
    await r.open();
    await r.ready();
    await r.unit();
    await r.unit();
    expect(c.says()).toEqual(MUTED);
    expect(r.controls()).toEqual(['muted', 'none']);
    expect(
      r.streams[1]?.units.map(unit => sentUnit(unit, r.streams[1]?.linkClass).packet.every(byte => byte === 0)),
    ).toEqual([true, true]);
  });
});

describe('Talk to test', () => {
  test('says Listening only once real sound has left the page', async () => {
    const r = rig();
    mounted = await mount(<TalkToTest client={r.client as never} createMic={r.createMic} machine="desk" />);
    const text = (): string => mounted?.container.textContent ?? '';
    await interact(() => mounted?.container.querySelector<HTMLElement>('[data-voice-talk-start]')?.click());
    await r.open();
    await r.ready();
    expect(text()).not.toContain('Listening');
    expect(text()).toContain('Starting the microphone');
    await r.unit();
    expect(text()).toContain('Listening. Say something, then pause.');
  });
});
