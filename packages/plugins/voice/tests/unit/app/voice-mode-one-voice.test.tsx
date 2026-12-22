import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { type StreamSnapshot, SPEAK_FRAME_BYTES, decodeLineFrame } from '../../../contract/index.ts';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { MicSource, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { SpeakerPort, SpeakRequest } from '../../../app/lib/voice-chat/ports.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { PANEL_CLASS, replyUnit } from '../../support/app/stream-wire.ts';

/**
 * ONE REPLY VOICE PER VOICE-MODE SESSION. The machine's voice is the session's from the stream's first `ready`; late sound waits
 * ("Catching up…") and never switches; the phone's own voice takes over ONLY when the machine's voice is gone, says so once, and
 * never gives the session back. The page half is real (panel, stream client, machine speaker, live lines, the read-aloud
 * controller); the machine, the microphone, the player and the phone's own voice are fakes. The lines are made up.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NONCE = 'dddddddddddddddd';
const GONE_SENTENCE = "desk's voice stopped working, so this phone's voice reads the rest.";

const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };

function rig() {
  const sent: (string | Uint8Array)[] = [];
  let listeners: PluginSocketListeners | undefined;
  let sockets = 0;
  const socket: PluginSocket = { send: frame => void sent.push(frame), close: () => undefined };
  const client = {
    call: async () => ({
      state: 'ready',
      machine: 'desk',
      label: 'Speech',
      sizeBytes: 1,
      doneBytes: 1,
      loaded: false,
    }),
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      listeners = given;
      sockets += 1;
      return socket;
    },
  };
  const deviceSaid: SpeakRequest[] = [];
  const device: SpeakerPort = {
    supported: true,
    voices: () => [{ id: 'd', name: 'Device', lang: 'en-US', local: true, isDefault: true }],
    unlock: () => undefined,
    speak: request => void deviceSaid.push(request),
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
  const store = createVoiceModeStore();
  const log: unknown[][] = [];
  return {
    client,
    reader,
    player,
    store,
    device,
    deviceSaid,
    log,
    sockets: () => sockets,
    /** The lines the page sent the machine to speak, in order. */
    lineFrames: () =>
      sent
        .filter((frame): frame is string => typeof frame === 'string' && frame.length === SPEAK_FRAME_BYTES)
        .map(frame => decodeLineFrame(frame)),
    open: () => interact(() => listeners?.onOpen?.()),
    close: (code: number) => interact(() => listeners?.onClose('gone', code)),
    frame: (patch: Partial<StreamSnapshot> = {}) =>
      interact(() =>
        listeners?.onFrame?.(replyUnit({ nonce: NONCE, reply: 'ready', state: 'listening', ...patch }, PANEL_CLASS)),
      ),
  };
}

const wait = (ms: number): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, ms)));
const until = async (condition: () => boolean, what: string): Promise<void> => {
  for (let tries = 0; tries < 200; tries += 1) {
    if (condition()) return;
    await wait(25);
  }
  throw new Error(`timed out waiting for ${what}`);
};

const said = (r: ReturnType<typeof rig>) => r.store.get('ferret-1').status;

async function begin(r: ReturnType<typeof rig>): Promise<void> {
  mounted = await mount(
    <ReadAloudProvider controller={r.reader}>
      <VoiceModeSlot
        client={r.client as never}
        createMic={() => mic}
        createPlayer={() => r.player}
        deviceSpeaker={() => r.device}
        fallback={<textarea data-composer="" />}
        ferretId="ferret-1"
        reconnectMs={() => 20}
        store={r.store}
        turn={{ state: 'your-turn', live: true }}
      />
    </ReadAloudProvider>,
  );
  await interact(() => r.store.start('ferret-1', 'desk'));
  await until(() => r.sockets() === 1, 'the first stream to be opened');
  await r.open();
  await r.frame();
}

const REPLY = '<voice>Let me check.</voice>';
const none = (): void => undefined;
const say = (r: ReturnType<typeof rig>, text: string): boolean | undefined =>
  r.store.live('ferret-1')?.say({ id: text, text, kind: 'first' }, none);

/** What `console.info` was told about the voice, for the suite. */
const spy = (r: ReturnType<typeof rig>): (() => void) => {
  const original = console.info;
  console.info = (...args: unknown[]) => {
    if (args[0] === '[voice-mode] reply voice') r.log.push(args);
  };
  return () => {
    console.info = original;
  };
};

describe('late machine sound waits; it never switches voice', () => {
  test('a reading whose first sound is 20 s late is never handed to the phone: the sentence says "Catching up…" and loses it on first sound', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.reader.read('k', REPLY));
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Let me check.' }]);
    expect(said(r).sentence).not.toContain('Catching up');
    // The machine's sound does not come (it waits behind speech already queued, at the downlink's 1x pace).
    await wait(1_700);
    expect(said(r).sentence).toContain('Catching up…');
    expect(r.deviceSaid).toEqual([]);
    expect(said(r).voice).not.toBe('device');
    // Nothing the page does with a late sound is a switch: well past the old 8 s limit it would still be the machine's.
    await r.frame({ audio: { id: 0, samples: 100, last: false } });
    expect(said(r).sentence).not.toContain('Catching up');
    expect(said(r).voice).toBe('machine');
    expect(r.deviceSaid).toEqual([]);
  }, 15_000);
});

describe('the machine voice going away is the only thing that moves the session to the phone', () => {
  test('mid-session the stream says absent: the next live line goes to the phone, it is said once, and a later ready on a reopened stream does not move it back', async () => {
    const r = rig();
    const restore = spy(r);
    try {
      await begin(r);
      // The machine reads the first line.
      expect(say(r, 'Looking now.')).toBe(true);
      expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Looking now.' }]);
      expect(r.deviceSaid).toEqual([]);
      // The machine's voice is gone.
      await r.frame({ reply: 'absent' });
      expect(said(r).sentence).toContain(GONE_SENTENCE);
      expect(r.log).toEqual([['[voice-mode] reply voice', { from: 'machine', to: 'device', reason: 'reply_absent' }]]);
      expect(say(r, 'Next step.')).toBe(true);
      expect(r.deviceSaid.map(each => each.segments)).toEqual([['Next step.']]);
      expect(r.lineFrames()).toHaveLength(1);
      // The stream is lost and reopened, and the machine says ready again: the session stays on the phone.
      await r.close(1011);
      await until(() => r.sockets() === 2, 'the second stream to be opened');
      await r.open();
      await r.frame({ reply: 'ready' });
      expect(say(r, 'Another step.')).toBe(true);
      expect(r.deviceSaid.map(each => each.segments)).toEqual([['Next step.'], ['Another step.']]);
      expect(r.lineFrames()).toHaveLength(1);
      // Said once, never repeated.
      expect(said(r).sentence.split(GONE_SENTENCE)).toHaveLength(2);
      expect(r.log).toHaveLength(1);
    } finally {
      restore();
    }
  });

  test('a line that fails as reply_voice_absent moves the session to the phone the same way', async () => {
    const r = rig();
    await begin(r);
    expect(say(r, 'Looking now.')).toBe(true);
    await r.frame({ audio: { id: 0, samples: 0, last: true, failed: 'reply_voice_absent' } });
    expect(said(r).sentence).toContain(GONE_SENTENCE);
    expect(say(r, 'Next step.')).toBe(true);
    expect(r.deviceSaid.map(each => each.segments)).toEqual([['Next step.']]);
  });

  test('a line refused queue_full is skipped: the machine stays the voice, nothing is read by the phone, nothing is said', async () => {
    const r = rig();
    await begin(r);
    expect(say(r, 'Looking now.')).toBe(true);
    await r.frame({ audio: { id: 0, samples: 0, last: true, failed: 'queue_full' } });
    expect(said(r).sentence).not.toContain('stopped working');
    expect(say(r, 'Next step.')).toBe(true);
    expect(r.deviceSaid).toEqual([]);
    expect(r.lineFrames().map(frame => ('text' in frame ? frame.text : frame.t))).toEqual([
      'Looking now.',
      'Next step.',
    ]);
  });

  test('a reopen keeps the machine voice: a line said during the gap is spoken by the machine after it, never by the phone', async () => {
    const r = rig();
    await begin(r);
    await r.close(1011);
    // The stream is gone: the line is kept for the next one, not handed to the phone.
    expect(say(r, 'During the gap.')).toBe(true);
    expect(r.deviceSaid).toEqual([]);
    await until(() => r.sockets() === 2, 'the second stream to be opened');
    await r.open();
    await r.frame({ reply: 'ready' });
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'During the gap.' }]);
    expect(r.deviceSaid).toEqual([]);
    expect(said(r).sentence).not.toContain('stopped working');
  });
});

describe('nothing said during a reconnect is lost', () => {
  test('an ordinary reply that finishes while the stream is lost is read by the machine once the next stream opens', async () => {
    const r = rig();
    await begin(r);
    await r.close(1011);
    await interact(() => r.reader.read('k', REPLY));
    expect(r.reader.getState().status).toBe('reading');
    await until(() => r.sockets() === 2, 'the second stream to be opened');
    await r.open();
    await r.frame({ reply: 'ready' });
    await until(() => r.lineFrames().length === 1, 'the reading to reach the machine');
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Let me check.' }]);
    expect(r.deviceSaid).toEqual([]);
    expect(r.reader.getState().status).toBe('reading');
  });

  test('a final tagged line said during the gap survives a first retry that closes before it opens', async () => {
    const r = rig();
    await begin(r);
    await r.close(1011);
    const told: string[] = [];
    expect(
      r.store
        .live('ferret-1')
        ?.say({ id: 'All done.', text: 'All done.', kind: 'first' }, outcome => told.push(outcome)),
    ).toBe(true);
    await until(() => r.sockets() === 2, 'the first retry');
    // The retry closes before it ever opens.
    await r.close(1011);
    await until(() => r.sockets() === 3, 'the second retry');
    await r.open();
    await r.frame({ reply: 'ready' });
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'All done.' }]);
    expect(told).toEqual([]);
    expect(r.deviceSaid).toEqual([]);
  });
});
