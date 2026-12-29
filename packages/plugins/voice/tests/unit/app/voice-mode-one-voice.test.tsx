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
import { pageClock } from '../../support/app/page-clock.ts';
import { PANEL_CLASS, replyUnit } from '../../support/app/stream-wire.ts';

/**
 * ONE REPLY VOICE PER VOICE-MODE SESSION, FOR THE WHOLE CALL (owner 2026-12-24). The machine's voice is the call's when the machine has a
 * reply voice installed (read at the start of the call); late sound waits ("Catching up…"); a broken voice speaks nothing, says so once and
 * is tried again by the next message; the phone's own voice speaks ONLY when the person chose it, the machine has none installed, or this
 * device cannot play the machine's sound. The page half is real (panel, stream client, machine speaker, live lines, the read-aloud
 * controller); the machine, the microphone, the player and the phone's own voice are fakes. The lines are made up.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NONCE = 'dddddddddddddddd';
const STOPPED_SENTENCE =
  "desk's voice stopped. Nothing is spoken; the words stay in the chat, and the next message tries it again.";

const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };

function rig(
  options: {
    readonly replyVoice?: 'ready' | 'not_installed' | 'installing';
    /** The read of "is a reply voice installed" answers only when this resolves (never, when it is left open). */
    readonly readAnswers?: Promise<void>;
  } = {},
) {
  const sent: (string | Uint8Array)[] = [];
  let listeners: PluginSocketListeners | undefined;
  let sockets = 0;
  const socket: PluginSocket = { send: frame => void sent.push(frame), close: () => undefined };
  const client = {
    call: async (route?: string) => {
      if (options.readAnswers !== undefined && String(route).includes('reply-voice')) await options.readAnswers;
      return {
        state: options.replyVoice ?? 'ready',
        machine: 'desk',
        label: 'Speech',
        sizeBytes: 1,
        doneBytes: 1,
        loaded: false,
      };
    },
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

const { wait } = pageClock();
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

describe('a broken machine voice speaks nothing, says so once, and the phone’s voice never takes over', () => {
  test('mid-session the stream says absent: the sentence says the voice stopped, the next line is still asked of the machine, the phone says nothing, a reopen changes nothing', async () => {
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
      expect(said(r).sentence).toContain(STOPPED_SENTENCE);
      expect(r.log).toEqual([['[voice-mode] reply voice', { broken: true, reason: 'reply_absent' }]]);
      // The next message tries the machine's voice again (it is handed to the machine, never to the phone).
      expect(say(r, 'Next step.')).toBe(true);
      expect(r.lineFrames().map(frame => ('text' in frame ? frame.text : frame.t))).toEqual([
        'Looking now.',
        'Next step.',
      ]);
      expect(r.deviceSaid).toEqual([]);
      // The stream is lost and reopened, and the machine says ready again: still the machine's, said once.
      await r.close(1011);
      await until(() => r.sockets() === 2, 'the second stream to be opened');
      await r.open();
      await r.frame({ reply: 'ready' });
      expect(say(r, 'Another step.')).toBe(true);
      expect(r.deviceSaid).toEqual([]);
      expect(said(r).sentence.split(STOPPED_SENTENCE)).toHaveLength(2);
      expect(r.log).toHaveLength(1);
    } finally {
      restore();
    }
  });

  test('a line that fails as reply_voice_absent or reply_voice_slow is the same: nothing is spoken by the phone, one sentence, and the machine speaking again ends it', async () => {
    const r = rig();
    await begin(r);
    expect(say(r, 'Looking now.')).toBe(true);
    await r.frame({ audio: { id: 0, samples: 0, last: true, failed: 'reply_voice_slow' } });
    expect(said(r).sentence).toContain(STOPPED_SENTENCE);
    expect(say(r, 'Next step.')).toBe(true);
    expect(r.deviceSaid).toEqual([]);
    // The next message's line sounds: the machine's voice is back, and the sentence is gone.
    await r.frame({ audio: { id: 1, samples: 100, last: false } });
    expect(said(r).sentence).not.toContain(STOPPED_SENTENCE);
    expect(r.deviceSaid).toEqual([]);
  });

  test('a voice that does not fit in memory from the first moment on: text only, one sentence that says why, the phone speaks nothing, and the voice coming back ends it', async () => {
    const r = rig();
    await begin(r);
    await r.frame({ reply: 'absent' });
    expect(say(r, 'Looking now.')).toBe(true);
    await r.frame({ reply: 'absent', audio: { id: 0, samples: 0, last: true, failed: 'reply_voice_no_room' } });
    expect(said(r).sentence).toContain(
      'has too little free memory for its voice. Nothing is spoken; the words stay in the chat',
    );
    expect(said(r).sentence).not.toContain(STOPPED_SENTENCE);
    await interact(() => r.reader.read('k', REPLY));
    expect(r.deviceSaid).toEqual([]);
    await r.frame({ audio: { id: 1, samples: 100, last: false } });
    expect(said(r).sentence).not.toContain('too little free memory');
    expect(r.deviceSaid).toEqual([]);
  });

  test('the end-of-turn reading of a reply the broken voice could not make is NOT read by the phone: the words stay in the chat', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.reader.read('k', REPLY));
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Let me check.' }]);
    await r.frame({ audio: { id: 0, samples: 0, last: true, failed: 'reply_voice_absent' } });
    expect(r.deviceSaid).toEqual([]);
    expect(r.reader.getState().status).toBe('failed');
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

describe('who spoke each line: one voice for the whole call', () => {
  test('a machine with NO reply voice installed: the phone’s voice speaks every line, from the first, whatever its stream says later', async () => {
    const r = rig({ replyVoice: 'not_installed' });
    await begin(r);
    await wait(50);
    await r.frame({ reply: 'absent' });
    expect(say(r, 'One.')).toBe(true);
    await r.frame({ reply: 'ready' });
    // The phone's voice says one line at a time: the second waits for the first, and neither goes to the machine.
    expect(say(r, 'Two.')).toBe(true);
    expect(r.deviceSaid.map(each => each.segments)).toEqual([['One.']]);
    expect(r.lineFrames()).toEqual([]);
    expect(said(r).sentence).not.toContain('stopped');
  });

  test('a call with a slow voice, one that fails in the middle and a lost stream with reconnect: every line is the machine’s, the phone speaks none', async () => {
    const r = rig();
    await begin(r);
    await wait(50);
    // Late: the first line waits ("Catching up…"), well past the old limit, and is still the machine's.
    expect(say(r, 'One.')).toBe(true);
    await wait(1_700);
    expect(said(r).sentence).toContain('Catching up…');
    await r.frame({ audio: { id: 0, samples: 100, last: true } });
    // Fails in the middle: the next line is made badly, the one after tries the machine again.
    expect(say(r, 'Two.')).toBe(true);
    await r.frame({ audio: { id: 1, samples: 0, last: true, failed: 'reply_voice_absent' } });
    expect(said(r).sentence).toContain(STOPPED_SENTENCE);
    expect(say(r, 'Three.')).toBe(true);
    // A lost stream, reconnected: a line said in the gap goes to the next stream, still the machine's.
    await r.close(1011);
    expect(say(r, 'Four.')).toBe(true);
    await until(() => r.sockets() === 2, 'the second stream to be opened');
    await r.open();
    await r.frame({ reply: 'ready' });
    expect(say(r, 'Five.')).toBe(true);
    const machine = r.lineFrames().map(frame => ('text' in frame ? frame.text : frame.t));
    expect(machine).toEqual(expect.arrayContaining(['One.', 'Two.', 'Three.', 'Four.', 'Five.']));
    expect(r.deviceSaid).toEqual([]);
  }, 15_000);
});

describe('the call decides before its first sound (castiel 2026-12-26; lori 2026-12-26)', () => {
  for (const stream of ['ready', 'absent'] as const)
    test(`a computer that is switching voices (the read says "installing") keeps the machine’s voice when its stream says ${stream}: the browser’s never speaks`, async () => {
      const r = rig({ replyVoice: 'installing' });
      await begin(r);
      await wait(50);
      // While a switch runs the stream itself says absent; the line is still the machine's to try (it speaks once the switch is done).
      await r.frame({ reply: stream });
      expect(say(r, 'One.')).toBe(true);
      expect(r.lineFrames().map(frame => ('text' in frame ? frame.text : frame.t))).toEqual(['One.']);
      expect(r.deviceSaid).toEqual([]);
    });

  test('while the read is open the first line WAITS for it, and a computer with no reply voice gets the phone’s voice from that line, never a failed machine line', async () => {
    let answer: () => void = () => undefined;
    const r = rig({ replyVoice: 'not_installed', readAnswers: new Promise<void>(resolve => (answer = resolve)) });
    await begin(r);
    expect(say(r, 'One.')).toBe(true);
    await wait(500);
    expect(r.lineFrames()).toEqual([]);
    expect(r.deviceSaid).toEqual([]);
    answer();
    await wait(50);
    expect(r.deviceSaid.map(each => each.segments)).toEqual([['One.']]);
    expect(r.lineFrames()).toEqual([]);
  });

  test('a read that never answers is given up after 2 s: the line goes on, and the stream’s first reply state (ready) keeps the machine’s voice', async () => {
    const r = rig({ readAnswers: new Promise<void>(() => undefined) });
    await begin(r);
    expect(say(r, 'One.')).toBe(true);
    await wait(1_900);
    expect(r.lineFrames()).toEqual([]);
    await wait(300);
    expect(r.lineFrames().map(frame => ('text' in frame ? frame.text : frame.t))).toEqual(['One.']);
    expect(r.deviceSaid).toEqual([]);
  });
});

describe('a first install says so (castiel 2026-12-26)', () => {
  test('a machine that is installing its voice and has none yet: nothing is spoken by the phone, and the sentence says "The voice is still installing."', async () => {
    const r = rig({ replyVoice: 'installing' });
    await begin(r);
    await wait(50);
    await r.frame({ reply: 'absent' });
    expect(said(r).sentence).toContain('The voice is still installing.');
    expect(said(r).sentence).not.toContain('stopped');
    expect(say(r, 'One.')).toBe(true);
    expect(r.deviceSaid).toEqual([]);
  });
});
