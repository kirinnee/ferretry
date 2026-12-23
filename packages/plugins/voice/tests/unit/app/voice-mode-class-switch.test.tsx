import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import type { ReactElement } from 'react';
import { type StreamSnapshot, UNIT_SAMPLES } from '../../../contract/index.ts';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { SLOW_LINK_NOTE, type StreamPlace } from '../../../app/lib/voice-mode/link-switch.ts';
import type { MicSource, MicUnit, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { SpeakerPort } from '../../../app/lib/voice-chat/ports.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { replyUnit, sentUnit, unitOf } from '../../support/app/stream-wire.ts';
import { pageClock } from '../../support/app/page-clock.ts';

const { wait: clockWait } = pageClock();

/**
 * A call opens in one class and stays; only a link that has failed to carry it for a sustained time steps it down to A, once, and
 * it says so on screen. The step down at the 10 s boundary drains first: the stream is closed and reopened only
 * once the machine has looked at every unit sent by the boundary and no line of its voice is playing. Ending it sooner drops the
 * person's unscanned audio (the daemon ends on `end`) and cuts the machine's voice mid-word. A switch that waits too long is
 * deferred to the next boundary, never forced.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NONCE = 'eeeeeeeeeeeeeeee';
const QUIET = new Int16Array(UNIT_SAMPLES).fill(60);
const BOUNDARY_MS = 40;
/** How long the link must fail without a break before the stream steps down (the page's is a minute). */
const DOWN_AFTER_MS = 80;
const WAIT_MS = 400;
const SENT = 50;

const unit = (patch: Partial<StreamSnapshot> = {}): Uint8Array =>
  replyUnit({ nonce: NONCE, reply: 'ready', ...patch }, 'clean');

function rig(options: { readonly flapping?: boolean; readonly working?: boolean } = {}) {
  const starts: Record<string, unknown>[] = [];
  const closes: (number | undefined)[] = [];
  /** Every control the device said upstream (`end` is the person leaving voice mode). */
  const controls: string[] = [];
  let listeners!: PluginSocketListeners;
  let onUnit: ((unit: MicUnit) => void) | undefined;
  /** How long the sound already handed to the speaker still has to play. */
  let remaining = 0;
  let stops = 0;
  const fakePlayer: ReplyPlayer = {
    position: () => undefined,
    play: () => undefined,
    stop: () => {
      stops += 1;
    },
    remainingMs: () => remaining,
    close: () => undefined,
  };
  const socket: PluginSocket = {
    send: frame => {
      if (typeof frame === 'string' && frame.startsWith('{"t":"start"')) starts.push(JSON.parse(frame));
      else if (typeof frame !== 'string')
        controls.push(sentUnit(frame, starts.at(-1)?.class === 'a' ? 'a' : 'clean').control);
    },
    close: code => void closes.push(code),
  };
  const client = {
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      listeners = given;
      return socket;
    },
  };
  const mic: MicSource = {
    start: async next => {
      onUnit = next;
    },
    setMuted: () => undefined,
    stop: () => undefined,
  };
  const device: SpeakerPort = {
    supported: true,
    voices: () => [],
    unlock: () => undefined,
    speak: () => undefined,
    stop: () => undefined,
  };
  let reading: StreamPlace = 'clean';
  /** Every other look at the link reads worse: a detector that flaps. */
  let looks = 0;
  const classSwitch = {
    everyMs: BOUNDARY_MS,
    downAfterMs: DOWN_AFTER_MS,
    start: () => 'clean' as const,
    place: (): StreamPlace => (options.flapping === true ? (looks++ % 2 === 0 ? 'a' : 'clean') : reading),
  };
  const controller = createReadAloud({ speaker: device, language: () => 'en-US' });
  const store = createVoiceModeStore();
  const tree = (): ReactElement => (
    <ReadAloudProvider controller={controller}>
      <VoiceModeSlot
        classSwitch={classSwitch}
        client={client}
        createMic={() => mic}
        createPlayer={() => fakePlayer}
        fallback={<textarea data-composer="" />}
        ferretId="ferret-1"
        switchWaitMs={WAIT_MS}
        store={store}
        turn={{ state: options.working === true ? 'working' : 'your-turn', live: true }}
      />
    </ReadAloudProvider>
  );
  return {
    starts,
    closes,
    controls,
    store,
    tree,
    stops: () => stops,
    /** The link now reads as `place`: the next boundary decides. */
    linkReads: (place: StreamPlace) => {
      reading = place;
    },
    playFor: (ms: number) => {
      remaining = ms;
    },
    sentence: () => store.get('ferret-1').status.sentence,
    open: () => interact(() => listeners.onOpen?.()),
    frame: (patch: Partial<StreamSnapshot>) => interact(() => listeners.onFrame?.(unit(patch))),
    sendUnits: (count: number) =>
      interact(() => {
        for (let index = 0; index < count; index += 1) onUnit?.(unitOf(QUIET, false));
      }),
  };
}

const wait = (ms: number): Promise<void> => clockWait(ms);
/** Lets `ms` pass in short steps: React holds a state change inside one long act scope until it ends, so a timer it starts would not start. */
const pass = async (ms: number): Promise<void> => {
  for (let spent = 0; spent < ms; spent += 20) await wait(20);
};
const until = async (condition: () => boolean, what: string): Promise<void> => {
  for (let tries = 0; tries < 80; tries += 1) {
    if (condition()) return;
    await wait(25);
  }
  throw new Error(`timed out waiting for ${what}`);
};

/** A clean-class machine stream that is up, with the person's microphone having sent `SENT` units, none looked at yet. */
async function begin(r: ReturnType<typeof rig>): Promise<void> {
  mounted = await mount(r.tree());
  await interact(() => r.store.start('ferret-1', 'desk'));
  await r.open();
  await r.frame({ scanned: 0 });
  await r.sendUnits(SENT);
}

describe('a class switch drains the stream before it closes it', () => {
  test('RED→GREEN (before: it closed at once): units sent past `scanned` are all looked at before the old stream closes, then the stream reopens in the new class', async () => {
    const r = rig();
    await begin(r);
    expect(r.starts[0]).toMatchObject({ class: 'clean' });
    r.linkReads('a');
    await pass(BOUNDARY_MS * 4); // several boundaries: the switch is decided, the machine has seen none of the 50 units
    await r.frame({ scanned: 10 }); // still short of the units sent at the boundary
    await pass(BOUNDARY_MS * 2);
    expect(r.closes).toEqual([]);
    expect(r.starts).toHaveLength(1);
    await r.frame({ scanned: SENT });
    await until(() => r.closes.length === 1, 'the old stream to close once the machine has seen everything');
    expect(r.closes).toEqual([1001]);
    await wait(BOUNDARY_MS);
    await r.open(); // the next stream's socket opens: it says its start
    expect(r.starts).toHaveLength(2);
    expect(r.starts[1]).toMatchObject({ class: 'a', purpose: 'chat' });
  });

  test('a muted call stays muted in the new class: the first unit says so', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.store.setMuted('ferret-1', true));
    await r.sendUnits(1);
    await r.frame({ scanned: SENT + 1 });
    r.linkReads('a');
    await until(() => r.closes.length === 1, 'the old stream to close');
    await wait(BOUNDARY_MS);
    await r.open();
    expect(r.starts).toHaveLength(2);
    const before = r.controls.length;
    await r.sendUnits(2);
    expect(r.controls.slice(before)).toEqual(['muted', 'none']);
  });

  test('RED→GREEN: a machine line that is playing is not cut: the switch waits for it to end', async () => {
    const r = rig();
    await begin(r);
    await interact(
      () =>
        void r.store
          .live('ferret-1')
          ?.say({ id: 'Looking at the build.', text: 'Looking at the build.', kind: 'first' }, () => undefined),
    );
    r.playFor(60_000);
    await r.frame({ scanned: SENT, audio: { id: 0, samples: 100, last: true } });
    r.linkReads('a');
    await pass(BOUNDARY_MS * 6); // everything is looked at; the line is still being heard
    expect(r.closes).toEqual([]);
    expect(r.stops()).toBe(0);
    r.playFor(0);
    await until(() => r.closes.length === 1, 'the line to end and the stream to switch');
    expect(r.closes).toEqual([1001]);
  });

  test('a switch that waits past the bound is given up, never forced; the next boundary asks again and it goes through once drained', async () => {
    const r = rig();
    await begin(r);
    r.linkReads('a');
    await pass(WAIT_MS + BOUNDARY_MS * 5); // the bound ran out with the machine behind: nothing was closed, nothing dropped
    expect(r.closes).toEqual([]);
    expect(r.starts).toHaveLength(1);
    await r.frame({ scanned: SENT });
    await until(() => r.closes.length === 1, 'the deferred switch to go through at a later boundary');
    expect(r.closes).toEqual([1001]);
    await wait(BOUNDARY_MS);
    await r.open(); // the next stream's socket opens: it says its start
    expect(r.starts).toHaveLength(2);
  });
});

describe('a call stays in its class: only a sustained failure steps it down, once, saying so', () => {
  test('a detector that flaps never reopens the stream', async () => {
    const r = rig({ flapping: true });
    await begin(r);
    await r.frame({ scanned: SENT });
    await pass(BOUNDARY_MS * 40);
    expect(r.closes).toEqual([]);
    expect(r.starts).toHaveLength(1);
    expect(r.sentence()).not.toContain(SLOW_LINK_NOTE);
  });

  test('a link that fails for the whole wait steps down once, says so on screen, and never goes back up', async () => {
    const r = rig();
    await begin(r);
    await r.frame({ scanned: SENT });
    expect(r.sentence()).not.toContain(SLOW_LINK_NOTE);
    r.linkReads('a');
    await until(() => r.closes.length === 1, 'the sustained failure to step the stream down');
    expect(r.closes).toEqual([1001]);
    await wait(BOUNDARY_MS);
    await r.open();
    expect(r.starts).toHaveLength(2);
    expect(r.starts[1]).toMatchObject({ class: 'a' });
    await until(() => r.sentence().includes(SLOW_LINK_NOTE), 'the status line to say the sound quality is lower');
    // The link recovers, for far longer than any boundary: the call stays in A and keeps saying so.
    r.linkReads('clean');
    await pass(BOUNDARY_MS * 40);
    expect(r.starts).toHaveLength(2);
    expect(r.closes).toEqual([1001]);
    expect(r.sentence()).toContain(SLOW_LINK_NOTE);
  });

  test('RED→GREEN (review 4015, round 1): the wait counts only once the stream is ready, not while it is still opening', async () => {
    const r = rig();
    mounted = await mount(r.tree());
    await interact(() => r.store.start('ferret-1', 'desk'));
    await r.open(); // the socket is open, but the machine has told nothing yet
    r.linkReads('a');
    await pass(DOWN_AFTER_MS * 4); // the link "failed" for several waits while the stream was not even up
    expect(r.closes).toEqual([]);
    await r.frame({ scanned: 0 }); // now it is ready: the wait starts here
    await pass(BOUNDARY_MS);
    expect(r.closes).toEqual([]);
    await until(() => r.closes.length === 1, 'a whole wait of failing boundaries after the stream was ready');
    expect(r.closes).toEqual([1001]);
  });

  test('RED→GREEN (review 4015, round 1): a busy stretch breaks the wait: bad samples either side of it are not sustained', async () => {
    const r = rig();
    await begin(r);
    await r.frame({ scanned: SENT });
    r.linkReads('a');
    await pass(BOUNDARY_MS * 1.5); // one failing sample...
    r.playFor(60_000);
    await interact(
      () =>
        void r.store
          .live('ferret-1')
          ?.say({ id: 'Looking at the build.', text: 'Looking at the build.', kind: 'first' }, () => undefined),
    );
    await pass(DOWN_AFTER_MS * 2); // ...a reply sounds while the link keeps reading bad...
    r.playFor(0);
    await interact(() => r.store.live('ferret-1')?.quiet());
    await pass(BOUNDARY_MS); // ...and the first idle sample after it is again only one bad sample
    expect(r.closes).toEqual([]);
    await until(() => r.closes.length === 1, 'a whole wait of idle failing boundaries after the reply');
  });

  test("RED→GREEN (review 4015, round 2): the clean stream is never closed while the ferret's own turn is working, however idle the microphone and speaker are", async () => {
    const r = rig({ working: true });
    await begin(r);
    await r.frame({ scanned: SENT });
    r.linkReads('a');
    await pass(WAIT_MS * 2 + BOUNDARY_MS * 6);
    expect(r.closes).toEqual([]);
    expect(r.starts).toHaveLength(1);
  });

  test('while a reply is sounding the stream is not reopened, however long the link has failed', async () => {
    const r = rig();
    await begin(r);
    await r.frame({ scanned: SENT });
    r.playFor(60_000);
    await interact(
      () =>
        void r.store
          .live('ferret-1')
          ?.say({ id: 'Working on it.', text: 'Working on it.', kind: 'first' }, () => undefined),
    );
    r.linkReads('a');
    await pass(WAIT_MS * 2 + BOUNDARY_MS * 6); // far past the failure wait, and past the drain bound: nothing closed
    expect(r.closes).toEqual([]);
    expect(r.starts).toHaveLength(1);
    expect(r.sentence()).not.toContain(SLOW_LINK_NOTE);
  });
});

describe('a class switch is not the person stopping', () => {
  test('RED→GREEN (before: it said `end` and closed 1000, so the machine told the ferret voice mode was off): no `end`, no normal close, voice mode stays on, and the next stream is the same voice mode', async () => {
    const r = rig();
    await begin(r);
    const session = r.store.get('ferret-1').session;
    expect(session).toBeDefined();
    r.linkReads('a');
    await r.frame({ scanned: SENT });
    await until(() => r.closes.length === 1, 'the stream to switch class');
    expect(r.closes).toEqual([1001]);
    expect(r.controls).not.toContain('end');
    expect(r.store.get('ferret-1')).toMatchObject({ active: true, session });
    await wait(BOUNDARY_MS);
    await r.open();
    expect(r.starts).toHaveLength(2);
    expect(r.starts[1]).toMatchObject({ class: 'a', session });
  });

  test('the person stopping still says `end` and closes normally, once', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.store.end('ferret-1', undefined));
    await until(() => r.closes.length === 1, 'the stream to close');
    expect(r.closes).toEqual([1000]);
    expect(r.controls.filter(control => control === 'end')).toHaveLength(1);
  });
});

describe('a class switch never leaves the machine', () => {
  test('a link that reads worse than A (B) keeps the stream in class A on the machine: no phone engine to go to', async () => {
    const r = rig();
    await begin(r);
    r.linkReads('a'); // B reads as A: the smallest unit, still on the machine
    await r.frame({ scanned: SENT });
    await until(() => r.closes.length === 1, 'the switch to class A');
    await wait(BOUNDARY_MS);
    await r.open();
    await pass(BOUNDARY_MS * 6);
    expect(r.starts).toHaveLength(2);
    expect(r.starts[1]).toMatchObject({ class: 'a' });
    expect(r.store.get('ferret-1')).toMatchObject({ active: true, notice: null });
  });
});
