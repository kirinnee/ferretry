import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import type { ReactElement } from 'react';
import { type StreamSnapshot, UNIT_SAMPLES } from '../../../contract/index.ts';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { StreamPlace } from '../../../app/lib/voice-mode/link-switch.ts';
import type { MicSource, MicUnit, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { SpeakerPort } from '../../../app/lib/voice-chat/ports.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { replyUnit, unitOf } from '../../support/app/stream-wire.ts';

/**
 * A class switch (clean ↔ A) at the 10 s boundary drains like the hand-off to the phone: the stream is closed and reopened only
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
const WAIT_MS = 400;
const SENT = 50;

const unit = (patch: Partial<StreamSnapshot> = {}): Uint8Array =>
  replyUnit({ nonce: NONCE, reply: 'ready', ...patch }, 'clean');

function rig() {
  const starts: Record<string, unknown>[] = [];
  const closes: (number | undefined)[] = [];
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
  const classSwitch = { everyMs: BOUNDARY_MS, start: () => 'clean' as const, place: () => reading };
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
        handoffWaitMs={WAIT_MS}
        renderPhone={() => <p data-phone="" />}
        store={store}
        turn={{ state: 'your-turn', live: true }}
      />
    </ReadAloudProvider>
  );
  return {
    starts,
    closes,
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
    open: () => interact(() => listeners.onOpen?.()),
    frame: (patch: Partial<StreamSnapshot>) => interact(() => listeners.onFrame?.(unit(patch))),
    sendUnits: (count: number) =>
      interact(() => {
        for (let index = 0; index < count; index += 1) onUnit?.(unitOf(QUIET, false));
      }),
  };
}

const wait = (ms: number): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, ms)));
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
    expect(r.closes).toEqual([1000]);
    await wait(BOUNDARY_MS);
    await r.open(); // the next stream's socket opens: it says its start
    expect(r.starts).toHaveLength(2);
    expect(r.starts[1]).toMatchObject({ class: 'a', purpose: 'chat' });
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
    expect(r.closes).toEqual([1000]);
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
    expect(r.closes).toEqual([1000]);
    await wait(BOUNDARY_MS);
    await r.open(); // the next stream's socket opens: it says its start
    expect(r.starts).toHaveLength(2);
  });
});

describe('a class switch and the hand-off to the phone at once', () => {
  test('RED→GREEN (before: the switch drained first and reopened the stream only to leave): the hand-off cancels a pending switch', async () => {
    const r = rig();
    await begin(r);
    r.linkReads('a');
    await pass(BOUNDARY_MS * 2); // the switch is decided: it owes the 50 units sent so far
    await r.sendUnits(20);
    r.linkReads('phone'); // the stale switcher now says phone: the hand-off owes 70
    await pass(BOUNDARY_MS * 2);
    await r.frame({ scanned: SENT }); // the old switch's debt is paid, the hand-off's is not
    await pass(BOUNDARY_MS * 3);
    expect(r.closes).toEqual([]);
    expect(r.starts).toHaveLength(1);
    await r.frame({ scanned: SENT + 20 });
    await until(() => r.closes.length === 1, 'the hand-off to leave the stream');
    expect(r.starts).toHaveLength(1);
    expect(r.store.get('ferret-1').engine).toBe('phone');
  });
});

describe('a reopened stream starts with nothing the old one said', () => {
  test("RED→GREEN (before: the old stream's scanned count stood in for the new one): a hand-off after a switch waits for the NEW stream to look at its units", async () => {
    const r = rig();
    await begin(r);
    r.linkReads('a');
    await r.frame({ scanned: SENT });
    await until(() => r.closes.length === 1, 'the switch to close the old stream');
    await wait(BOUNDARY_MS);
    await r.open();
    await wait(BOUNDARY_MS);
    await r.sendUnits(5); // the new stream has sent five units and been told nothing yet
    r.linkReads('phone');
    await pass(BOUNDARY_MS * 4);
    expect(r.closes).toEqual([1000]); // still only the old one: the new stream has not looked at its five
    await r.frame({ scanned: 5 });
    await until(() => r.closes.length === 2, 'the new stream to be left once it has looked at its units');
    expect(r.store.get('ferret-1').engine).toBe('phone');
  });
});

describe('a loop that went to the phone because of the link', () => {
  test('asks on the same timer whether to come back, and stays on the phone while the link has not been better for a minute', async () => {
    const r = rig();
    await begin(r);
    r.linkReads('a');
    await interact(() => r.store.fallBack('ferret-1', 'Slow connection', true));
    await pass(BOUNDARY_MS * 4);
    expect(r.store.get('ferret-1').engine).toBe('phone');
    expect(mounted?.container.querySelector('[data-phone]')).not.toBeNull();
  });
});
