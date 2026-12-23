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
import { browserMic, type MicEnvironment } from '../../../app/lib/stream/mic-source.ts';
import { openVoiceStream } from '../../../app/lib/stream/voice-stream.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { quietPage } from '../../support/app/mic-page.ts';
import { pageClock } from '../../support/app/page-clock.ts';
import { downUnit, micUnit } from '../../support/app/stream-wire.ts';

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

describe('the browser is still asking for the microphone', () => {
  /** The REAL microphone and stream over a browser whose question the suite answers by hand. */
  const track = { readyState: 'live', stop: () => undefined as unknown };
  const asking = (permission: PermissionState | undefined, encoder?: () => Promise<never>, refuses = false) => {
    let grant: (() => void) | undefined;
    let refuse: ((cause: unknown) => void) | undefined;
    const log = { asked: 0, released: 0, connections: 0, closes: [] as unknown[], ended: 0, failed: 0 };
    const environment: MicEnvironment = {
      ...quietPage,
      permission: async () => permission,
      getUserMedia: () => {
        log.asked += 1;
        return new Promise((resolve, reject) => {
          grant = () =>
            resolve({
              getTracks: () => [Object.assign(track, { readyState: 'live', stop: () => (log.released += 1) })],
            } as unknown as MediaStream);
          refuse = reject;
        });
      },
      createContext: () => {
        throw new Error('this suite never captures');
      },
    };
    let listeners: PluginSocketListeners | undefined;
    const handle = openVoiceStream(
      {
        socket: (_route, _params, given) => {
          if (refuses) throw new Error('voice is not allowed here');
          log.connections += 1;
          listeners = given;
          return { send: () => undefined, close: code => void log.closes.push(code) };
        },
      },
      { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'chat', ferretId: 'f1' },
      browserMic(environment, encoder ?? (() => new Promise(() => undefined))),
      {
        onSnapshot: () => undefined,
        onWords: () => undefined,
        onEnded: () => (log.ended += 1),
        onMicFailed: () => (log.failed += 1),
      },
      { muted: false },
    );
    const flush = async (): Promise<void> => {
      for (let round = 0; round < 8; round += 1) await new Promise(resolve => setImmediate(resolve));
    };
    return {
      log,
      handle,
      flush,
      open: () => listeners?.onOpen?.(),
      grant: async () => {
        grant?.();
        await flush();
      },
      refuse: async () => {
        refuse?.(new DOMException('no', 'NotAllowedError'));
        await flush();
      },
    };
  };

  test.each(['prompt', undefined] as const)(
    'permission %s: no connection until the answer (the machine ends one with no sound for 5 s), then ONE, and one question',
    async permission => {
      const r = asking(permission);
      await r.flush();
      expect(r.log).toMatchObject({ asked: 1, connections: 0 });
      await r.grant();
      expect(r.log.connections).toBe(1);
      r.open();
      await r.flush();
      expect(r.log).toMatchObject({ asked: 1, connections: 1, released: 0, ended: 0, failed: 0 });
    },
  );

  test('already allowed: the connection opens at once and the microphone as it does', async () => {
    const r = asking('granted');
    await r.flush();
    expect(r.log).toMatchObject({ asked: 0, connections: 1 });
    r.open();
    await r.flush();
    expect(r.log.asked).toBe(1);
  });

  test.each(['prompt', 'granted'] as const)(
    'permission %s and a connection that is refused by a throw: the call ends once, nothing blames the microphone, and it is let go',
    async permission => {
      const r = asking(permission, undefined, true);
      await r.flush();
      if (permission === 'prompt') await r.grant();
      expect(r.log).toMatchObject({ connections: 0, ended: 1, failed: 0, released: permission === 'prompt' ? 1 : 0 });
    },
  );

  test('the microphone is pulled out between the yes and the connection: the browser is asked again', async () => {
    const r = asking('prompt');
    await r.flush();
    await r.grant();
    track.readyState = 'ended';
    r.open();
    await r.flush();
    expect(r.log.asked).toBe(2);
  });

  test('End while the question is open: no connection, ended once, and a late yes lets the microphone go', async () => {
    const r = asking('prompt');
    await r.flush();
    r.handle.stop();
    await r.grant();
    expect(r.log).toMatchObject({ connections: 0, released: 1, ended: 1, failed: 0 });
  });

  test('End between the yes and the connection: the microphone is let go', async () => {
    const r = asking('prompt');
    await r.flush();
    await r.grant();
    r.handle.stop();
    expect(r.log).toMatchObject({ released: 1, ended: 1 });
  });

  test('refused: said once, no connection', async () => {
    const r = asking('prompt');
    await r.flush();
    await r.refuse();
    expect(r.log).toMatchObject({ connections: 0, failed: 1, ended: 1 });
  });

  test('a start that fails after the yes lets the microphone go (the browser would show it as in use)', async () => {
    const r = asking('prompt', async () => {
      throw new Error('no encoder');
    });
    await r.flush();
    await r.grant();
    r.open();
    await r.flush();
    expect(r.log).toMatchObject({ failed: 1, ended: 1, released: 1 });
  });
});
