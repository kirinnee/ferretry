import { afterEach, describe, expect, test } from 'bun:test';
import { type LinkMode, type LinkModePort, publishLinkMode } from '@ferretry/plugin-connections/contract';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import type { ReactElement } from 'react';
import type { StreamSnapshot } from '../../../contract/index.ts';
import { quietPage } from '../../support/app/mic-page.ts';
import { COLD_LINK_CLASS, downUnit, micUnit } from '../../support/app/stream-wire.ts';
import { PhoneSession } from '../../../app/components/voice-mode-phone.tsx';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { browserMic } from '../../../app/lib/stream/mic-source.ts';
import type { MicSource, MicUnit } from '../../../app/lib/stream/voice-stream.ts';
import { IDLE, type ReadAloudController } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { CaptureMonitor, MicMeter, MicMeterPort } from '../../../app/lib/stt/level-monitor.ts';
import { DEFAULT_STT_SETTINGS } from '../../../app/lib/stt/stt-settings.ts';
import { slowLinkBanner, slowLinkNotSentBanner, turnInFlight } from '../../../app/lib/voice-mode/phone-loop.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { fakeRecognitionProvider } from '../../support/app/browser-recognition.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * A slow link (high performance mode) turning on in the middle of a machine voice chat, with the REAL phone panel taking over:
 * the person's Mute survives the handoff (the phone opens no microphone the person had muted), and a turn in flight (the
 * person talking, or the machine turning their words into text) is allowed to settle first, so the utterance is delivered
 * once by the machine and the phone then starts clean.
 */

const UNCONFIRMED = "Slow connection: switched to this phone's speech; your last words may not have been sent";

let mounted: Mounted | null = null;
let withdraw: (() => void) | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  withdraw?.();
  withdraw = undefined;
});

const NONCE = 'aaaaaaaaaaaaaaaa';
const unit = (patch: Partial<StreamSnapshot> = {}): Uint8Array =>
  downUnit({ nonce: NONCE, ...patch }, [], COLD_LINK_CLASS);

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

const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });

const rig = (handoffWaitMs?: number, makeMic?: () => MicSource) => {
  const provider = fakeRecognitionProvider({ endsOnStop: true });
  const analyser = {
    fftSize: 32,
    smoothingTimeConstant: 0,
    minDecibels: -90,
    maxDecibels: -10,
    getFloatTimeDomainData: (target: Float32Array) => target.fill(0),
  };
  const monitor: CaptureMonitor = { createAnalyser: () => ({ analyser, disconnect: () => undefined }) };
  const meter: MicMeter = { monitor, release: () => undefined };
  const meterPort: MicMeterPort = { open: async () => meter };
  /** Every request the PHONE makes: the entry ask (`POST /v1/voice/entry`) and any utterance it sends. */
  const phoneCalls: string[] = [];
  const phoneClient = {
    call: async (route: string) => {
      phoneCalls.push(route);
      return { sent: true, ferret: 'ferret-1', disposition: 'delivered' } as never;
    },
  };
  const closes: (number | undefined)[] = [];
  let listeners!: PluginSocketListeners;
  let streams = 0;
  const socket: PluginSocket = { send: () => undefined, close: code => void closes.push(code) };
  const streamClient = {
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      streams += 1;
      listeners = given;
      return socket;
    },
  };
  /** The microphone's units, fed by the test: what the page counts as sent. */
  let feed: ((unit: MicUnit) => void) | undefined;
  const mic: MicSource = {
    start: async onUnit => {
      feed = onUnit;
    },
    setMuted: () => undefined,
    stop: () => undefined,
  };
  const reader = {
    supported: true,
    getState: () => IDLE,
    subscribe: () => () => undefined,
  } as unknown as ReadAloudController;
  const store = createVoiceModeStore();
  const tree = (): ReactElement => (
    <ReadAloudProvider controller={reader}>
      <VoiceModeSlot
        client={streamClient}
        createMic={makeMic ?? (() => mic)}
        fallback={<textarea data-composer="" />}
        ferretId="ferret-1"
        {...(handoffWaitMs === undefined ? {} : { handoffWaitMs })}
        renderPhone={props => (
          <PhoneSession
            {...props}
            client={phoneClient}
            daemon={daemon}
            dictation={{ recognition: provider, meter: meterPort }}
            settings={{ ...DEFAULT_STT_SETTINGS, engine: 'browser', enhancement: false }}
          />
        )}
        store={store}
        turn={{ state: 'your-turn', live: true }}
      />
    </ReadAloudProvider>
  );
  return {
    provider,
    phoneCalls,
    closes,
    store,
    tree,
    streams: () => streams,
    /** The microphone gives the machine `count` more units. */
    speak: (count: number) =>
      interact(() => {
        for (let each = 0; each < count; each += 1) feed?.(micUnit(0));
      }),
    frame: (patch: Partial<StreamSnapshot>) => interact(() => listeners.onFrame(unit(patch))),
    open: () => interact(() => listeners.onOpen?.()),
  };
};

const wait = (ms: number): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, ms)));
const until = async (condition: () => boolean, what: string): Promise<void> => {
  for (let tries = 0; tries < 60; tries += 1) {
    if (condition()) return;
    await wait(50);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;
const click = (selector: string): Promise<void> => interact(() => (q(selector) as HTMLButtonElement).click());
const engine = (r: ReturnType<typeof rig>): string => r.store.get('ferret-1').engine;

/** A machine voice chat that is up: the panel mounted, the stream open, one listening snapshot in. */
const begin = async (r: ReturnType<typeof rig>) => {
  const mode = link('normal');
  mounted = await mount(r.tree());
  await interact(() => r.store.start('ferret-1', 'desk'));
  await r.open();
  await r.frame({});
  expect(r.streams()).toBe(1);
  return mode;
};

describe('the person’s Mute survives the handoff to the phone', () => {
  test('muted on the machine, then a slow link: the phone opens no microphone and stays muted until Unmute', async () => {
    const r = rig();
    const mode = await begin(r);
    await click('[data-voice-mode-mute]');
    expect(q('[data-voice-mode-mute]')?.getAttribute('aria-pressed')).toBe('true');
    await mode.set('saver');
    await until(() => q('[data-engine="phone"]') !== null, 'the phone panel');
    expect(r.closes).toEqual([1000]);
    // The phone's loop would start a take within a quarter of a second; a muted person gets none.
    await wait(600);
    expect(r.provider.created).toBe(0);
    expect(q('[data-voice-mode-mute]')?.getAttribute('aria-pressed')).toBe('true');
    expect(q('[data-voice-mode-mute]')?.textContent).toContain('Unmute');
    expect(q('[data-voice-mode-status]')?.textContent).toContain('Muted');
    await click('[data-voice-mode-mute]');
    expect(q('[data-voice-mode-mute]')?.getAttribute('aria-pressed')).toBe('false');
    await until(() => r.provider.created === 1, 'listening after the person pressed Unmute');
  }, 20_000);

  test('not muted: the phone listens as before', async () => {
    const r = rig();
    const mode = await begin(r);
    await mode.set('saver');
    await until(() => r.provider.created === 1, 'the phone to listen');
    expect(q('[data-voice-mode-mute]')?.getAttribute('aria-pressed')).toBe('false');
  }, 20_000);
});

describe('a handoff waits for the machine turn in flight to settle', () => {
  test('turnInFlight: a turn has begun and its outcome has not arrived', () => {
    expect(turnInFlight({ turn: 0 })).toBe(false);
    expect(turnInFlight({ turn: 1 })).toBe(true);
    expect(turnInFlight({ turn: 1, last: { turn: 1 } })).toBe(false);
    expect(turnInFlight({ turn: 2, last: { turn: 1 } })).toBe(true);
  });

  test('Hearing, then finalizing: the stream stays open, the utterance is delivered once by the machine, then the phone takes over', async () => {
    const r = rig();
    const mode = await begin(r);
    await r.frame({ state: 'hearing', turn: 1 });
    await mode.set('saver');
    expect(r.closes).toEqual([]);
    expect(engine(r)).toBe('machine');
    expect(q('[data-voice-mode-status]')?.textContent).toContain('finishing what you said');
    // The person stops: the machine turns the pause into words and hands them to the ferret.
    await r.frame({ state: 'working', turn: 1 });
    expect(r.closes).toEqual([]);
    expect(engine(r)).toBe('machine');
    // Delivered, once, under the machine's own send id.
    await r.frame({ state: 'listening', turn: 1, last: { turn: 1, outcome: 'sent', sendId: 's:1' } });
    await until(() => engine(r) === 'phone', 'the phone to take over');
    expect(r.closes).toEqual([1000]);
    expect(r.store.get('ferret-1')).toMatchObject({ active: true, banner: slowLinkBanner });
    // The phone never sent that utterance a second time: its only request is the entry ask.
    await wait(100);
    expect(r.phoneCalls).toEqual(['POST /v1/voice/entry']);
  }, 20_000);

  test('finalizing alone: the same, and an utterance with no words (dropped) settles it too', async () => {
    const r = rig();
    const mode = await begin(r);
    await r.frame({ state: 'working', turn: 1 });
    await mode.set('saver');
    expect(r.closes).toEqual([]);
    await r.frame({ state: 'listening', turn: 1, last: { turn: 1, outcome: 'dropped' } });
    await until(() => engine(r) === 'phone', 'the phone to take over');
    expect(r.closes).toEqual([1000]);
  }, 20_000);

  test('Muted hides the machine’s phase, but not that a turn is in flight: it still waits', async () => {
    const r = rig();
    const mode = await begin(r);
    await r.frame({ state: 'hearing', turn: 1 });
    await r.frame({ state: 'muted', turn: 1 });
    await mode.set('saver');
    expect(r.closes).toEqual([]);
    expect(engine(r)).toBe('machine');
  }, 20_000);

  test('a machine that never settles is left after the bound, and the phone takes over', async () => {
    const r = rig(120);
    const mode = await begin(r);
    await r.frame({ state: 'hearing', turn: 1 });
    await mode.set('saver');
    expect(r.closes).toEqual([]);
    await until(() => engine(r) === 'phone', 'the bound to run out');
    expect(r.closes).toEqual([1000]);
    expect(r.store.get('ferret-1').banner).toBe(UNCONFIRMED);
  }, 20_000);

  test('the mode turning off again while it waits leaves the machine call alone', async () => {
    const r = rig(120);
    const mode = await begin(r);
    await r.frame({ state: 'hearing', turn: 1 });
    await mode.set('saver');
    await mode.set('normal');
    await wait(300);
    expect(r.closes).toEqual([]);
    expect(engine(r)).toBe('machine');
  }, 20_000);

  test('idle at the moment the mode turns on: it hands over at once, as before', async () => {
    const r = rig();
    const mode = await begin(r);
    await r.frame({ state: 'listening', turn: 1, last: { turn: 1, outcome: 'sent', sendId: 's:1' } });
    await mode.set('saver');
    await until(() => engine(r) === 'phone', 'the phone to take over');
    expect(r.closes).toEqual([1000]);
  }, 20_000);
});

describe('speech already sent is acknowledged before the stream is left', () => {
  test('audio sent while the snapshot says idle: the handoff waits until the machine has looked at it, then leaves once, as a success', async () => {
    const r = rig();
    const mode = await begin(r);
    await r.speak(10);
    await r.frame({ state: 'listening', turn: 0, scanned: 3 });
    await mode.set('saver');
    // Idle and no turn in flight, but ten units went up and the machine has looked at three: nothing is closed.
    expect(r.closes).toEqual([]);
    expect(engine(r)).toBe('machine');
    expect(q('[data-voice-mode-status]')?.textContent).toContain('finishing what you said');
    await r.frame({ state: 'listening', turn: 0, scanned: 9 });
    expect(r.closes).toEqual([]);
    // The machine opens the turn those units held: it is in flight, so the stream still stays, and its outcome settles it.
    await r.frame({ state: 'hearing', turn: 1, scanned: 9 });
    expect(r.closes).toEqual([]);
    await r.frame({ state: 'listening', turn: 1, scanned: 10, last: { turn: 1, outcome: 'sent', sendId: 's:1' } });
    await until(() => engine(r) === 'phone', 'the phone to take over');
    expect(r.closes).toEqual([1000]);
    expect(r.store.get('ferret-1').banner).toBe(slowLinkBanner);
    await wait(100);
    expect(r.phoneCalls).toEqual(['POST /v1/voice/entry']);
  }, 20_000);

  test('the machine has looked at everything and found nothing: it leaves at once, with the success line', async () => {
    const r = rig();
    const mode = await begin(r);
    await r.speak(10);
    await r.frame({ state: 'listening', turn: 0, scanned: 10 });
    await mode.set('saver');
    await until(() => engine(r) === 'phone', 'the phone to take over');
    expect(r.closes).toEqual([1000]);
    expect(r.store.get('ferret-1').banner).toBe(slowLinkBanner);
  }, 20_000);

  test('the deadline forces the handoff with audio still unacknowledged: the banner says delivery could not be confirmed', async () => {
    const r = rig(120);
    const mode = await begin(r);
    await r.speak(10);
    await r.frame({ state: 'listening', turn: 0, scanned: 3 });
    await mode.set('saver');
    expect(r.closes).toEqual([]);
    await until(() => engine(r) === 'phone', 'the deadline to run out');
    expect(r.closes).toEqual([1000]);
    expect(r.store.get('ferret-1').banner).toBe(UNCONFIRMED);
    expect(r.store.get('ferret-1').banner).not.toBe(slowLinkBanner);
  }, 20_000);
});

describe('the microphone is released when the handoff beats the permission prompt', () => {
  test('machine voice opened with permission pending, then a slow link: the late capture is stopped, never wired', async () => {
    const stops: string[] = [];
    const contexts: number[] = [];
    let answer!: (stream: MediaStream) => void;
    const r = rig(undefined, () =>
      browserMic({
        ...quietPage,
        getUserMedia: () => new Promise<MediaStream>(resolve => (answer = resolve)),
        createContext: () => {
          contexts.push(1);
          throw new Error('no audio graph after the handoff');
        },
      }),
    );
    const mode = await begin(r);
    await mode.set('saver');
    await until(() => engine(r) === 'phone', 'the phone to take over');
    expect(r.closes).toEqual([1000]);
    // The browser's prompt is finally answered: the machine's old capture arrives after the phone started.
    const track = (name: string) => ({ stop: () => void stops.push(name) });
    answer({ getTracks: () => [track('one'), track('two')] } as unknown as MediaStream);
    await wait(50);
    expect(stops).toEqual(['one', 'two']);
    expect(contexts).toEqual([]);
  }, 20_000);
});

describe('a definite failure at the handoff is not shown as success', () => {
  test('send_refused while the handoff waits: the phone says the last words were not sent, with the reason', async () => {
    const r = rig();
    const mode = await begin(r);
    await r.frame({ state: 'working', turn: 1 });
    await mode.set('saver');
    expect(r.closes).toEqual([]);
    await r.frame({ state: 'listening', turn: 1, last: { turn: 1, outcome: 'failed', code: 'send_refused' } });
    await until(() => engine(r) === 'phone', 'the phone to take over');
    expect(r.closes).toEqual([1000]);
    const banner = r.store.get('ferret-1').banner;
    expect(banner).toBe(slowLinkNotSentBanner('send_refused'));
    expect(banner).toContain('not sent');
    expect(banner).toContain('the ferret could not take them');
    expect(banner).not.toBe(slowLinkBanner);
  }, 20_000);

  test('a cancelled turn (the phone did not answer the proof) says so too; an unknown code gives no raw code', async () => {
    const r = rig();
    const mode = await begin(r);
    await r.frame({ state: 'working', turn: 1 });
    await mode.set('saver');
    await r.frame({ state: 'listening', turn: 1, last: { turn: 1, outcome: 'cancelled', code: 'mystery_code' } });
    await until(() => engine(r) === 'phone', 'the phone to take over');
    const banner = r.store.get('ferret-1').banner;
    expect(banner).toBe(slowLinkNotSentBanner(undefined));
    expect(banner).not.toContain('mystery_code');
  }, 20_000);

  test('a code that is only an inherited object property gives no reason', () => {
    for (const code of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'unitValue'])
      expect(slowLinkNotSentBanner(code)).toBe(slowLinkNotSentBanner(undefined));
    expect(slowLinkNotSentBanner('constructor')).not.toContain('native code');
  });

  test('a failure from BEFORE the handoff was wanted is not carried: the ordinary line for an idle machine', async () => {
    const r = rig();
    const mode = await begin(r);
    await r.frame({ state: 'listening', turn: 1, last: { turn: 1, outcome: 'failed', code: 'send_refused' } });
    await mode.set('saver');
    await until(() => engine(r) === 'phone', 'the phone to take over');
    expect(r.store.get('ferret-1').banner).toBe(slowLinkBanner);
  }, 20_000);

  test('a delivered turn and an empty pass keep the ordinary line', async () => {
    const r = rig();
    const mode = await begin(r);
    await r.frame({ state: 'working', turn: 1 });
    await mode.set('saver');
    await r.frame({ state: 'listening', turn: 1, last: { turn: 1, outcome: 'dropped', code: 'no_words' } });
    await until(() => engine(r) === 'phone', 'the phone to take over');
    expect(r.store.get('ferret-1').banner).toBe(slowLinkBanner);
  }, 20_000);
});

describe('a daemon that sends no `scanned` (an older machine)', () => {
  test('audio already sent is never confirmed: the handoff waits to the bound, then shows the unconfirmed line', async () => {
    const r = rig(150);
    const mode = await begin(r);
    await r.speak(10);
    await r.frame({ state: 'listening', turn: 0 });
    await mode.set('saver');
    expect(r.closes).toEqual([]);
    expect(engine(r)).toBe('machine');
    await r.frame({ state: 'listening', turn: 0 });
    expect(r.closes).toEqual([]);
    await until(() => engine(r) === 'phone', 'the bound to run out');
    expect(r.closes).toEqual([1000]);
    expect(r.store.get('ferret-1').banner).toBe(UNCONFIRMED);
  }, 20_000);
});
