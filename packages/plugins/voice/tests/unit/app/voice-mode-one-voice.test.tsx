import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { type StreamSnapshot, SPEAK_FRAME_BYTES, decodeLineFrame } from '../../../contract/index.ts';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { registerSpeakerLock } from '../../../app/features/speaker-lock/speaker-lock.tsx';
import { noteClientDaemon } from '@ferretry/app/testing';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { silentVoice } from '../../../app/lib/voice-chat/silent-voice.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { MicSource, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { SpeakerEvent, SpeakerPort, SpeakerVoice, SpeakRequest } from '../../../app/lib/voice-chat/ports.ts';
import { LOAD_LIMIT_MS } from '../../../app/lib/voice-mode/session-voice.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { pageClock } from '../../support/app/page-clock.ts';
import { PANEL_CLASS, replyUnit } from '../../support/app/stream-wire.ts';

/**
 * ONE REPLY VOICE PER VOICE-MODE SESSION, FOR THE WHOLE CALL. The stream says before the
 * first sound whether the machine speaks; late sound waits ("Catching up…"); a voice that breaks in the middle speaks nothing, says so once
 * and is tried again by the next message; the phone's own voice has a WHOLE call or none of it. The page half is real (panel, stream client, machine speaker, live lines, the read-aloud
 * controller); the machine, the microphone, the player and the phone's own voice are fakes. The lines are made up.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NONCE = 'dddddddddddddddd';
const OWN: SpeakerVoice = { id: 'd', name: 'Device', lang: 'en-US', local: true, isDefault: true };
const AWAY: SpeakerVoice = { id: 'g', name: 'Google US English', lang: 'en-US', local: false, isDefault: true };
const STOPPED_SENTENCE =
  "desk's voice stopped. Nothing is spoken; the words stay in the chat, and the next message tries it again.";

const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };

interface RigOptions {
  /** What the stream's first unit says of the machine's voice: ready, when absent. */
  readonly first?: Partial<StreamSnapshot>;
  /** The voices of this device: one of its own, when absent. A function is asked each time (a browser loads them late). */
  readonly voices?: () => readonly SpeakerVoice[];
  /** The machine was measured too slow to speak (its reply voice view). */
  readonly tooSlow?: true;
  /** This device's player: whether it can play, and what of a line was heard. */
  readonly playing?: { failed: boolean; heard: number };
}

function rig(options: RigOptions = {}) {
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
      ...(options.tooSlow === undefined ? {} : { tooSlow: options.tooSlow }),
    }),
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      listeners = given;
      sockets += 1;
      return socket;
    },
  };
  const deviceSaid: SpeakRequest[] = [];
  const deviceTold: ((event: SpeakerEvent) => void)[] = [];
  const played: number[] = [];
  const device: SpeakerPort = {
    supported: true,
    voices: options.voices ?? (() => [OWN]),
    unlock: () => undefined,
    speak: (request, onEvent) => {
      deviceSaid.push(request);
      deviceTold.push(onEvent);
    },
    stop: () => undefined,
  };
  const reader = createReadAloud({ speaker: device, language: () => 'en-US' });
  const player: ReplyPlayer = {
    position: () => (options.playing === undefined ? undefined : { id: 0, samples: options.playing.heard }),
    play: (_packets, _samples, id) => void played.push(id),
    ...(options.playing === undefined ? {} : { failed: () => options.playing?.failed === true }),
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
    /** This device has said its line to the end. */
    deviceDone: () => interact(() => deviceTold.at(-1)?.({ type: 'end' })),
    /** The lines whose sound was handed to the player. */
    played,
    first: options.first ?? {},
    log,
    /** The start record of each stream that was opened. */
    starts: () =>
      sent.flatMap(frame => {
        if (typeof frame !== 'string' || !frame.includes('"t":"start"')) return [];
        return [JSON.parse(frame) as { readonly reply?: string }];
      }),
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

async function begin(
  r: ReturnType<typeof rig>,
  settings = new LiveVoiceSettingsStore(null),
  createPlayer: () => ReplyPlayer = () => r.player,
): Promise<void> {
  mounted = await mount(
    <LiveVoiceSettingsProvider store={settings}>
      <ReadAloudProvider controller={r.reader}>
        <VoiceModeSlot
          client={r.client as never}
          createMic={() => mic}
          createPlayer={createPlayer}
          deviceSpeaker={() => r.device}
          fallback={<textarea data-composer="" />}
          ferretId="ferret-1"
          reconnectMs={() => 20}
          store={r.store}
          turn={{ state: 'your-turn', live: true }}
        />
      </ReadAloudProvider>
    </LiveVoiceSettingsProvider>,
  );
  await interact(() => r.store.start('ferret-1', 'desk'));
  await until(() => r.sockets() === 1, 'the first stream to be opened');
  await r.open();
  await r.frame(r.first);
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

  test('a voice that no longer fits in memory in the middle of a call: text only, one sentence that says why, the phone speaks nothing, and the voice coming back ends it', async () => {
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
    // The first half of the call may just have been measured too slow: the call goes on in its voice all the same.
    expect(r.starts().map(start => start.reply)).toEqual(['machine', 'machine_anyway']);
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
    const r = rig({ first: { reply: 'absent', replyWhy: 'not_installed' } });
    await begin(r);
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

describe('the call decides before its first sound', () => {
  const machineSaid = (r: ReturnType<typeof rig>) =>
    r.lineFrames().map(frame => ('text' in frame ? frame.text : frame.t));
  const note = () => mounted?.container.querySelector('[data-voice-mode-device-reads]') ?? null;
  /** What a line said outside the page's own events changed is on the page. */
  const drawn = () => interact(() => undefined);
  const press = (what: string) => interact(() => mounted?.container.querySelector<HTMLElement>(`[${what}]`)?.click());
  const SLOW = "desk is too slow to read aloud without gaps. This device's own voice reads this call.";
  const REASONS = [
    ['too_slow', SLOW],
    ['not_started', "desk's voice did not start. This device's own voice reads this call."],
    ['no_memory', "There is not enough free memory on desk for its voice. This device's own voice reads this call."],
  ] as const;

  test('the note that every voice is heard, which has no height, stands BEFORE the line that says who reads: after it, it would lie on it', async () => {
    const r = rig({ first: { reply: 'absent', replyWhy: 'no_memory', speaker: { lock: 'unavailable' } } });
    const off = registerSpeakerLock(r.store);
    try {
      await begin(r);
      const lock = mounted?.container.querySelector('[data-speaker-note]');
      expect(lock?.textContent).toContain('every voice is heard');
      expect(note()?.textContent).toContain('There is not enough free memory on desk for its voice.');
      const behind = lock === null || lock === undefined ? 0 : lock.compareDocumentPosition(note() as Node);
      expect(behind & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    } finally {
      off();
    }
  });

  for (const stream of ['ready', 'absent'] as const)
    test(`a computer that is switching voices keeps the machine’s voice when its stream says ${stream}: the browser’s never speaks`, async () => {
      const r = rig({ first: { reply: stream, replyWhy: 'installing' } });
      await begin(r);
      // While a switch runs the line is still the machine's to try (it speaks once the switch is done).
      expect(say(r, 'One.')).toBe(true);
      expect(machineSaid(r)).toEqual(['One.']);
      expect(r.deviceSaid).toEqual([]);
      expect(note()).toBeNull();
    });

  for (const [why, sentence] of REASONS)
    test(`${why}: this device reads the WHOLE call, over a lost stream and a voice that comes back; the machine is asked for nothing and is never heard`, async () => {
      const r = rig({ first: { reply: 'absent', replyWhy: why } });
      await begin(r);
      expect(note()?.textContent).toContain(sentence);
      expect(said(r).sentence).toContain(sentence);
      expect(say(r, 'One.')).toBe(true);
      await r.deviceDone();
      // The machine's voice comes after all, and even says something by itself (its own question): it is not heard in this call.
      await r.frame({
        reply: 'ready',
        audio: { id: 7, samples: 640, last: true },
        packets: { count: 1, lengths: [3] },
      });
      expect(r.played).toEqual([]);
      expect(say(r, 'Two.')).toBe(true);
      await r.deviceDone();
      await r.close(1011);
      expect(say(r, 'Three.')).toBe(true);
      await until(() => r.sockets() === 2, 'the second stream to be opened');
      await r.open();
      await r.frame({ reply: undefined });
      await r.deviceDone();
      expect(say(r, 'Four.')).toBe(true);
      await interact(() => r.reader.read('k', REPLY));
      expect(r.deviceSaid.map(each => each.segments[0])).toEqual(['One.', 'Two.', 'Three.', 'Four.', 'Let me check.']);
      expect(r.lineFrames()).toEqual([]);
      // The second stream asks the machine for no voice at all: none is loaded for a call it does not read.
      expect(r.starts().map(start => start.reply)).toEqual(['machine', undefined]);
      expect(note()?.textContent).toContain(sentence);
    }, 15_000);

  test('two streams and two reasons: the line is said once, and stays put away', async () => {
    const r = rig({ first: { reply: 'absent', replyWhy: 'too_slow' } });
    await begin(r);
    expect(mounted?.container.querySelectorAll('[data-voice-mode-device-reads]')).toHaveLength(1);
    await interact(() => note()?.querySelector<HTMLElement>('[aria-label="Dismiss"]')?.click());
    expect(note()).toBeNull();
    await r.frame({ reply: 'absent', replyWhy: 'not_started' });
    expect(note()).toBeNull();
  });

  test('while the machine’s voice loads the first line WAITS, and the machine says it once it is ready', async () => {
    const r = rig({ first: { reply: 'loading' } });
    await begin(r);
    expect(say(r, 'One.')).toBe(true);
    await wait(500);
    expect(r.lineFrames()).toEqual([]);
    await r.frame({ reply: 'ready' });
    expect(machineSaid(r)).toEqual(['One.']);
    expect(r.deviceSaid).toEqual([]);
  });

  test('a whole reply waits the same way, and goes to this device whole when the machine is too slow', async () => {
    const r = rig({ first: { reply: 'loading' } });
    await begin(r);
    await interact(() => r.reader.read('k', REPLY));
    expect(r.lineFrames()).toEqual([]);
    await r.frame({ reply: 'absent', replyWhy: 'too_slow' });
    await until(() => r.deviceSaid.length === 1, 'this device to read');
    expect(r.deviceSaid[0]?.segments).toEqual(['Let me check.']);
    expect(r.lineFrames()).toEqual([]);
  });

  test('a load that does not end is not waited for longer than the limit; a voice that comes later changes nothing in this call, and has the next', async () => {
    const r = rig({ first: { reply: 'loading' } });
    noteClientDaemon(r.client, 'machine-1');
    const settings = new LiveVoiceSettingsStore(null);
    const before = settings.get();
    await begin(r, settings);
    expect(say(r, 'One.')).toBe(true);
    await wait(LOAD_LIMIT_MS - 200);
    expect(r.deviceSaid).toEqual([]);
    await wait(400);
    expect(r.deviceSaid.map(each => each.segments)).toEqual([['One.']]);
    await r.frame({ reply: 'ready' });
    await r.deviceDone();
    expect(say(r, 'Two.')).toBe(true);
    expect(r.lineFrames()).toEqual([]);
    expect(note()?.textContent).toContain("desk's voice took too long to start.");
    expect(mounted?.container.querySelector('[data-voice-mode-anyway]')).toBeNull();
    // Nothing is kept against the computer: the next call asks for its voice as ever, and has it.
    expect(settings.get()).toEqual(before);
    await mounted?.unmount();
    const again = rig();
    noteClientDaemon(again.client, 'machine-1');
    await begin(again, settings);
    expect(again.starts().map(start => start.reply)).toEqual(['machine']);
    expect(say(again, 'Three.')).toBe(true);
    expect(machineSaid(again)).toEqual(['Three.']);
    expect(note()).toBeNull();
  }, 30_000);

  test('a computer that is being measured again never keeps a line waiting', async () => {
    const r = rig({ first: { reply: 'loading', replyWhy: 'too_slow' } });
    await begin(r);
    expect(note()).toBeNull();
    expect(say(r, 'One.')).toBe(true);
    expect(r.deviceSaid.map(each => each.segments)).toEqual([['One.']]);
    await drawn();
    expect(note()?.textContent).toContain(SLOW);
  });

  test('a voice that sends the text away is never taken by itself, also when it was picked for reading aloud', async () => {
    const r = rig({ first: { reply: 'absent', replyWhy: 'too_slow' }, voices: () => [AWAY, OWN] });
    await begin(r);
    expect(say(r, 'One.')).toBe(true);
    await r.deviceDone();
    await interact(() => r.reader.read('k', REPLY, { voiceId: AWAY.id }));
    expect(r.deviceSaid.map(each => each.voice?.id)).toEqual([OWN.id, OWN.id]);
  });

  test('no voice that stays on this device: nothing is spoken by anyone, the page says so, and the words stay', async () => {
    const r = rig({ first: { reply: 'absent', replyWhy: 'too_slow' }, voices: () => [AWAY] });
    await begin(r);
    expect(note()).toBeNull();
    await until(() => note() !== null, 'the search for a voice to end');
    expect(note()?.textContent).toContain('This device has no voice of its own, so the replies stay text.');
    expect(say(r, 'One.')).toBe(false);
    await interact(() => r.reader.read('k', REPLY));
    await until(() => r.reader.getState().status === 'unavailable', 'the reading to end as text');
    expect([r.deviceSaid, r.lineFrames()]).toEqual([[], []]);
  });

  test('a voice that says it stays here and appears late: the line waits for it, and it reads the whole call', async () => {
    let there = false;
    const r = rig({ first: { reply: 'absent', replyWhy: 'too_slow' }, voices: () => (there ? [OWN] : []) });
    await begin(r);
    expect(say(r, 'One.')).toBe(true);
    await wait(300);
    expect(r.deviceSaid).toEqual([]);
    there = true;
    await until(() => r.deviceSaid.length === 1, 'this device to read');
    expect(r.deviceSaid[0]?.voice?.id).toBe(OWN.id);
    expect(note()?.textContent).toContain(SLOW);
  });

  test('a player that never worked: this device has the call. One that breaks after it was heard: silence and one sentence, never a second voice', async () => {
    const never = rig({ playing: { failed: true, heard: 0 } });
    await begin(never);
    expect(say(never, 'One.')).toBe(true);
    expect(never.deviceSaid).toHaveLength(1);
    await drawn();
    expect(note()?.textContent).toContain("This device cannot play desk's voice.");
    await mounted?.unmount();

    const playing = { failed: false, heard: 0 };
    const broke = rig({ playing });
    await begin(broke);
    expect(say(broke, 'One.')).toBe(true);
    playing.heard = 640;
    expect(say(broke, 'Two.')).toBe(true);
    playing.failed = true;
    expect(say(broke, 'Three.')).toBe(true);
    await broke.frame();
    expect(broke.deviceSaid).toEqual([]);
    expect(note()).toBeNull();
    expect(said(broke).sentence).toContain("This device can no longer play desk's voice.");
  });

  test('a device with no player at all: a whole reply too is read only by a voice that keeps the text here, and the page says so', async () => {
    const silent = (): ReplyPlayer => {
      throw new Error('no sound output');
    };
    for (const voices of [[AWAY, OWN], [AWAY]]) {
      const r = rig({ voices: () => voices });
      await begin(r, undefined, silent);
      await until(() => note() !== null, 'the line');
      // The person once picked the voice that sends the text away, for Read aloud.
      await interact(() => r.reader.read('k', REPLY, { voiceId: AWAY.id }));
      const own = voices.includes(OWN);
      expect(r.deviceSaid.map(each => each.voice?.id)).toEqual(own ? [OWN.id] : []);
      expect(note()?.textContent).toContain(
        own ? "This device's own voice reads this call." : 'the replies stay text.',
      );
      expect(r.starts().map(start => start.reply)).toEqual([undefined]);
      await mounted?.unmount();
      mounted = null;
      // The call is over: what was picked for Read aloud is its own again.
      await interact(() => r.reader.read('k2', REPLY, { voiceId: AWAY.id }));
      expect(r.deviceSaid.at(-1)?.voice?.id).toBe(AWAY.id);
    }
  });

  test('[Use desk’s voice anyway] before a word was said: the same call, a new stream that asks for it, and the machine reads', async () => {
    const r = rig({ first: { reply: 'absent', replyWhy: 'too_slow' } });
    await begin(r);
    expect(mounted?.container.querySelector('[data-voice-mode-anyway]')?.textContent).toBe("Use desk's voice anyway");
    await press('data-voice-mode-anyway');
    await until(() => r.sockets() === 2, 'the second stream to be opened');
    await r.open();
    await r.frame({ reply: 'ready' });
    expect(r.starts().map(start => start.reply)).toEqual(['machine', 'machine_anyway']);
    expect(note()).toBeNull();
    expect(say(r, 'One.')).toBe(true);
    expect(machineSaid(r)).toEqual(['One.']);
    expect(r.deviceSaid).toEqual([]);
  });

  test('pressed after this device has begun: this call stays its own, the line says from when, and the choice is kept by the computer’s id', async () => {
    const r = rig({ first: { reply: 'absent', replyWhy: 'too_slow' } });
    noteClientDaemon(r.client, 'machine-1');
    const settings = new LiveVoiceSettingsStore(null);
    await begin(r, settings);
    expect(say(r, 'One.')).toBe(true);
    await r.deviceDone();
    await press('data-voice-mode-anyway');
    expect(note()?.textContent).toContain("desk's voice reads from the next call on.");
    expect(mounted?.container.querySelector('[data-voice-mode-anyway]')).toBeNull();
    expect(say(r, 'Two.')).toBe(true);
    expect(r.deviceSaid).toHaveLength(2);
    expect(r.sockets()).toBe(1);
    expect(settings.get().anywayOn).toEqual(['machine-1']);
  });

  test('the choice made before: the call asks for that voice from its first stream, and it is forgotten once the computer is fast enough', async () => {
    for (const [tooSlow, kept] of [
      [true, ['machine-1']],
      [undefined, []],
    ] as const) {
      const r = rig(tooSlow === undefined ? {} : { tooSlow });
      noteClientDaemon(r.client, 'machine-1');
      const settings = new LiveVoiceSettingsStore(null);
      settings.update({ anywayOn: ['machine-1'] });
      await begin(r, settings);
      await wait(50);
      expect(r.starts().map(start => start.reply)).toEqual(['machine_anyway']);
      expect(settings.get().anywayOn).toEqual([...kept]);
      expect(note()).toBeNull();
      await mounted?.unmount();
      mounted = null;
    }
  });

  test('a choice for another computer says nothing here', async () => {
    const r = rig();
    noteClientDaemon(r.client, 'machine-1');
    const settings = new LiveVoiceSettingsStore(null);
    settings.update({ anywayOn: ['machine-2'] });
    await begin(r, settings);
    expect(r.starts().map(start => start.reply)).toEqual(['machine']);
  });

  test('the person chose this device: no reason is given, and what the machine says by itself is not heard beside it', async () => {
    const r = rig({ first: { reply: 'absent', replyWhy: 'too_slow' } });
    const settings = new LiveVoiceSettingsStore(null);
    settings.update({ replyOnPhone: true });
    await begin(r, settings);
    expect(note()).toBeNull();
    expect(say(r, 'One.')).toBe(true);
    await r.frame({ reply: 'ready', audio: { id: 7, samples: 640, last: true }, packets: { count: 1, lengths: [3] } });
    expect([r.deviceSaid.length, r.played]).toEqual([1, []]);
  });

  test('a reading that waits for a tap: one plain button, gone with its press', async () => {
    const r = rig({ first: { reply: 'absent', replyWhy: 'too_slow' } });
    await begin(r);
    const button = () => mounted?.container.querySelector<HTMLElement>('[data-voice-mode-hear-reply]') ?? null;
    expect(button()).toBeNull();
    let presses = 0;
    await interact(() =>
      silentVoice.set(() => {
        presses += 1;
        silentVoice.set(null);
      }),
    );
    expect(button()?.textContent).toContain('Hear the reply');
    await press('data-voice-mode-hear-reply');
    expect(presses).toBe(1);
    expect(button()).toBeNull();
  });
});

describe('a first install says so (castiel 2026-12-26)', () => {
  test('a machine that is installing its voice and has none yet: nothing is spoken by the phone, and the sentence says "The voice is still installing."', async () => {
    const r = rig({ first: { reply: 'absent', replyWhy: 'installing' } });
    await begin(r);
    expect(said(r).sentence).toContain('The voice is still installing.');
    expect(said(r).sentence).not.toContain('stopped');
    expect(say(r, 'One.')).toBe(true);
    expect(r.deviceSaid).toEqual([]);
  });
});
