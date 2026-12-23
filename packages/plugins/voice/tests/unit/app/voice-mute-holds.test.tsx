import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocketListeners } from '@ferretry/kernel/manifest';
import { type StreamStart, UNIT_SAMPLES } from '../../../contract/index.ts';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { browserMic, type MicEnvironment } from '../../../app/lib/stream/mic-source.ts';
import { type MicSource, type ReplyPlayer, openVoiceStream } from '../../../app/lib/stream/voice-stream.ts';
import type { SpeakerPort } from '../../../app/lib/voice-chat/ports.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { quietPage } from '../../support/app/mic-page.ts';
import { pageClock } from '../../support/app/page-clock.ts';
import { sentUnit } from '../../support/app/stream-wire.ts';

/**
 * A NEW VOICE CONNECTION STARTS WITH THE MICROPHONE STATE ON SCREEN. A call opens more than one connection (a drop, a retry, a change of
 * link), each with a new microphone: a muted call stays muted on every one of them, from its first unit on. A chat connection nobody told
 * starts muted. The microphone here is the REAL one (`browserMic`) over a stand-in for the browser, so what leaves is what it made.
 */
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const { wait } = pageClock();
const until = async (condition: () => boolean, what: string): Promise<void> => {
  for (let tries = 0; tries < 200; tries += 1) {
    if (condition()) return;
    await wait(25);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const flush = async (): Promise<void> => {
  for (let round = 0; round < 8; round += 1) await new Promise(resolve => setImmediate(resolve));
};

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

/** Connections and real microphones: `speak` puts loud sound into the newest microphone. A packet is `1` for sound, `0` for silence. */
const rig = () => {
  const streams: { listeners: PluginSocketListeners; linkClass: 'a' | 'clean'; units: Uint8Array[]; said: string[] }[] =
    [];
  let node: { onaudioprocess: ((event: unknown) => void) | null } | undefined;
  /** Every capture handed out, oldest first: a browser gives a NEW one each time, and one that was stopped stays dead (it is silence). */
  const captures: { live: boolean }[] = [];
  let heard: { live: boolean } | undefined;
  const environment: MicEnvironment = {
    ...quietPage,
    getUserMedia: async () => {
      const capture = { live: true };
      captures.push(capture);
      const track = {
        get readyState() {
          return capture.live ? 'live' : 'ended';
        },
        stop: () => {
          capture.live = false;
        },
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      return { capture, getTracks: () => [track] } as unknown as MediaStream;
    },
    createContext: () =>
      ({
        sampleRate: 16_000,
        currentTime: 0,
        destination: {},
        createMediaStreamSource: (stream: { capture: { live: boolean } }) => {
          heard = stream.capture;
          return { connect: () => undefined, disconnect: () => undefined };
        },
        createScriptProcessor: () => {
          node = { onaudioprocess: null };
          return Object.assign(node, { connect: () => undefined, disconnect: () => undefined });
        },
        createGain: () => ({ gain: { value: 1 }, connect: () => undefined }),
        close: async () => undefined,
      }) as unknown as AudioContext,
  };
  const createMic = (): MicSource =>
    browserMic(environment, async () => ({
      engine: 'wasm',
      encode: async samples => Uint8Array.of(samples.some(sample => sample !== 0) ? 1 : 0),
      close: () => undefined,
    }));
  const client = {
    call: async () => ({ state: 'ready', machine: 'desk', label: 'Speech', sizeBytes: 1, doneBytes: 1, loaded: true }),
    socket: (_route: string, _params: unknown, listeners: PluginSocketListeners) => {
      const stream = {
        listeners,
        linkClass: 'clean' as 'a' | 'clean',
        units: [] as Uint8Array[],
        said: [] as string[],
      };
      streams.push(stream);
      return {
        send: (frame: string | Uint8Array) => {
          if (typeof frame !== 'string') stream.units.push(frame);
          else if (frame.startsWith('{"t":"start"')) stream.linkClass = JSON.parse(frame).class;
          else stream.said.push(frame);
        },
        close: () => undefined,
      };
    },
  };
  return {
    client,
    createMic,
    streams,
    captures,
    open: async () => {
      await interact(flush);
      await interact(() => streams.at(-1)?.listeners.onOpen?.());
      await interact(flush);
    },
    drop: () => interact(() => streams.at(-1)?.listeners.onClose('gone', 1011)),
    speak: async () => {
      const block = new Float32Array(UNIT_SAMPLES * 2).fill(heard?.live === true ? 0.5 : 0);
      await interact(async () => {
        node?.onaudioprocess?.({ inputBuffer: { getChannelData: () => block } });
        await flush();
      });
    },
    /** What the newest connection carried up: each unit's control, and whether it held sound. */
    up: () => {
      const stream = streams.at(-1);
      return (stream?.units ?? []).map(unit => {
        const { control, packet } = sentUnit(unit, stream?.linkClass);
        return { control, sound: packet[0] === 1 };
      });
    },
  };
};

const call = async (r: ReturnType<typeof rig>) => {
  const store = createVoiceModeStore();
  mounted = await mount(
    <ReadAloudProvider controller={reader}>
      <VoiceModeSlot
        client={r.client as never}
        createMic={r.createMic}
        createPlayer={() => player}
        fallback={<textarea />}
        ferretId="f1"
        reconnectMs={() => 60}
        store={store}
        turn={undefined}
      />
    </ReadAloudProvider>,
  );
  await interact(() => store.start('f1', 'desk'));
  await until(() => r.streams.length === 1, 'the first connection');
  return store;
};

type Up = ReturnType<ReturnType<typeof rig>['up']>;
const SILENT: Up = [
  { control: 'muted', sound: false },
  { control: 'none', sound: false },
];
/**
 * Unmute, then two blocks of 80 ms (four units of 40 ms): the first 150 ms may hold sound from before the press, so three units are
 * silence and the sound begins inside the fourth; the machine is told once.
 */
const UNMUTED: Up = [
  { control: 'unmuted', sound: false },
  { control: 'none', sound: false },
  { control: 'none', sound: false },
  { control: 'none', sound: true },
];
const LIVE: Up = [
  { control: 'none', sound: true },
  { control: 'none', sound: true },
];

describe('a muted call stays muted on every connection it opens', () => {
  test('a dropped connection comes back muted, from its first unit on', async () => {
    const r = rig();
    const store = await call(r);
    await r.open();
    await r.speak();
    expect(r.up()).toEqual(LIVE);
    await interact(() => store.setMuted('f1', true));
    await r.drop();
    await until(() => r.streams.length === 2, 'the second connection');
    await r.open();
    await r.speak();
    expect(r.up()).toEqual(SILENT);
    // Unmute brings the sound back on this connection (its first 150 ms are silence, as after every Unmute).
    await interact(() => store.setMuted('f1', false));
    await r.speak();
    await r.speak();
    expect(r.up().slice(2)).toEqual(UNMUTED);
    // The first connection let its capture go; the second has one of its own.
    expect(r.captures).toEqual([{ live: false }, { live: true }]);
  });

  test('Mute pressed while the call reconnects', async () => {
    const r = rig();
    const store = await call(r);
    await r.open();
    await r.speak();
    await r.drop();
    await interact(() => store.setMuted('f1', true));
    await until(() => r.streams.length === 2, 'the second connection');
    await r.open();
    await r.speak();
    expect(r.up()).toEqual(SILENT);
    await interact(() => store.setMuted('f1', false));
    await r.speak();
    await r.speak();
    expect(r.up().slice(2)).toEqual(UNMUTED);
  });

  test('Unmute pressed while the call reconnects: the new connection is live', async () => {
    const r = rig();
    const store = await call(r);
    await r.open();
    await interact(() => store.setMuted('f1', true));
    await r.speak();
    await r.drop();
    await interact(() => store.setMuted('f1', false));
    await until(() => r.streams.length === 2, 'the second connection');
    await r.open();
    await r.speak();
    expect(r.up()).toEqual(LIVE);
  });

  test('Mute pressed before the first connection is up', async () => {
    const r = rig();
    const store = await call(r);
    await interact(() => store.setMuted('f1', true));
    await r.open();
    await r.speak();
    expect(r.up()).toEqual(SILENT);
  });

  test('ending a muted call and starting a new one: the new one says it is not muted, and is not', async () => {
    const r = rig();
    const store = await call(r);
    await r.open();
    await interact(() => store.setMuted('f1', true));
    await interact(() => store.end('f1'));
    await interact(() => store.start('f1', 'desk'));
    await until(() => r.streams.length === 2, 'the new call');
    expect(store.get('f1').muted).toBe(false);
    await r.open();
    await r.speak();
    expect(r.up()).toEqual(LIVE);
  });
});

describe('a connection that was not told', () => {
  const open = (start: StreamStart, muted?: boolean) => {
    const r = rig();
    openVoiceStream(
      r.client,
      start,
      r.createMic(),
      { onSnapshot: () => undefined, onWords: () => undefined, onEnded: () => undefined, onMicFailed: () => undefined },
      muted === undefined ? {} : { muted },
    );
    return r;
  };
  const chat = { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'chat', ferretId: 'f1' } as const;

  test('a chat starts muted', async () => {
    const r = open(chat);
    await r.open();
    await r.speak();
    expect(r.up()).toEqual(SILENT);
  });

  test('a chat told it is not muted is live from its first unit', async () => {
    const r = open(chat, false);
    await r.open();
    await r.speak();
    expect(r.up()).toEqual(LIVE);
  });

  test('a test has no Mute on screen: it is live', async () => {
    const r = open({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' });
    await r.open();
    await r.speak();
    expect(r.up()).toEqual(LIVE);
  });
});

describe('"Mute reply voice" pressed while the call reconnects', () => {
  test('a line that waited for the connection is not said', async () => {
    const r = rig();
    const store = await call(r);
    await r.open();
    await r.drop();
    const told: string[] = [];
    // The line is handed over while there is no connection: it waits for the next one.
    await interact(
      () => void store.live('f1')?.say({ id: 'l1', text: 'Your key is ready.', kind: 'first' }, how => told.push(how)),
    );
    await interact(() => store.setReplyMuted('f1', true));
    await until(() => r.streams.length === 2, 'the second connection');
    await r.open();
    expect(r.streams[1]?.said.filter(frame => frame.includes('Your key'))).toEqual([]);
    expect(told).toEqual(['hushed']);
  });
});
