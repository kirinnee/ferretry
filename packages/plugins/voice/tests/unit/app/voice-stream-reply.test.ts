import { describe, expect, test } from 'bun:test';
import { installManualClock } from '@ferretry/app/testing';
import { advanceBy } from '../../support/app/clock-until.ts';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import {
  REPLY_AUDIO_SAMPLES,
  SPEAK_FRAME_BYTES,
  UNIT_SAMPLES,
  STREAM_CLOSES,
  type StreamSnapshot,
  decodeLineFrame,
  decodeSpeakFrame,
  encodeDropFrame,
  framesFor,
} from '../../../contract/index.ts';
import { silentMic } from '../../../app/lib/stream/mic-source.ts';
import { downUnit, micUnit } from '../../support/app/stream-wire.ts';
import {
  type MicSource,
  type MicUnit,
  openVoiceStream,
  type LineWordsEvent,
  type ReplyPlayer,
  type SpeechLineEvent,
} from '../../../app/lib/stream/voice-stream.ts';

const NONCE = 'bbbbbbbbbbbbbbbb';
/** One downlink unit: the audio its snapshot names is that many samples, as one 160-byte packet per 40 ms frame. */
const unit = (patch: Partial<StreamSnapshot>): Uint8Array =>
  downUnit(
    { nonce: NONCE, ...patch },
    Array.from({ length: framesFor(patch.audio?.samples ?? 0) }, () => new Uint8Array(160).fill(5)),
  );

function rig(options: { reply?: boolean } = {}) {
  const sent: (string | Uint8Array)[] = [];
  let listeners!: PluginSocketListeners;
  /** How many samples each play call was told are sound. */
  const played: number[] = [];
  const playedFor: number[] = [];
  let heardAt: { id: number; samples: number } | undefined;
  let playerStops = 0;
  let clock = 1_000;
  const socket: PluginSocket = { send: frame => void sent.push(frame), close: () => undefined };
  const client = {
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      listeners = given;
      return socket;
    },
  };
  const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };
  const player: ReplyPlayer = {
    position: () => heardAt,
    play: (_packets, samples, line) => {
      played.push(samples);
      playedFor.push(line);
    },
    stop: () => {
      playerStops += 1;
    },
    remainingMs: () => 0,
    close: () => undefined,
  };
  const events = {
    replies: [] as string[],
    lines: [] as SpeechLineEvent[],
    words: [] as LineWordsEvent[],
    ended: [] as { code: number | undefined }[],
    protocolErrors: 0,
  };
  const handle = openVoiceStream(
    client,
    options.reply === false
      ? { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' }
      : { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test', reply: 'machine' },
    mic,
    {
      onSnapshot: () => undefined,
      onWords: () => undefined,
      onEnded: ended => void events.ended.push(ended),
      onMicFailed: () => undefined,
      onReply: state => void events.replies.push(state),
      onSpeech: line => void events.lines.push(line),
      onLineWords: words => void events.words.push(words),
    },
    { player, now: () => clock },
  );
  return {
    handle,
    events,
    sent,
    played,
    playedFor,
    /** Where the person's ears are, as the player would say. */
    hearing: (cut: { id: number; samples: number } | undefined) => {
      heardAt = cut;
    },
    stops: () => playerStops,
    listeners: () => listeners,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('the browser end of the reply voice', () => {
  test('a stream that asks for it needs a player', () => {
    const client = { socket: () => ({ send: () => undefined, close: () => undefined }) };
    expect(() =>
      openVoiceStream(
        client,
        { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test', reply: 'machine' },
        silentMic(),
        {
          onSnapshot: () => undefined,
          onWords: () => undefined,
          onEnded: () => undefined,
          onMicFailed: () => undefined,
        },
      ),
    ).toThrow('needs a player');
  });

  test('speak sends one fixed-size frame per piece, with ids that count up, and says what it sent', () => {
    const r = rig();
    r.listeners().onOpen?.();
    const first = r.handle.speak('Let me check.');
    const second = r.handle.speak('Done.');
    expect(first).toEqual([{ id: 0, text: 'Let me check.' }]);
    expect(second).toEqual([{ id: 1, text: 'Done.' }]);
    const frames = r.sent.filter(
      (frame): frame is string => typeof frame === 'string' && frame.length === SPEAK_FRAME_BYTES,
    );
    expect(frames.map(frame => decodeSpeakFrame(frame))).toEqual([
      { t: 'speak', id: 0, text: 'Let me check.' },
      { t: 'speak', id: 1, text: 'Done.' },
    ]);
    const long = r.handle.speak('word '.repeat(600).trim());
    expect(long.length).toBeGreaterThan(1);
    expect(long.map(piece => piece.id)).toEqual(long.map((_, index) => 2 + index));
  });

  test('a line spoken before the stream opened is held, then sent right after the start record, timed from then', () => {
    const r = rig();
    // A transport drops a frame sent before it opened, and the machine reads a stream's first record as its start.
    expect(r.handle.speak('Let me check the build.')).toEqual([{ id: 0, text: 'Let me check the build.' }]);
    expect(r.sent).toEqual([]);
    r.advance(400);
    r.listeners().onOpen?.();
    expect(JSON.parse(r.sent[0] as string)).toMatchObject({ t: 'start', reply: 'machine' });
    expect(decodeSpeakFrame(r.sent[1] as string)).toEqual({ t: 'speak', id: 0, text: 'Let me check the build.' });
    r.advance(900);
    r.listeners().onFrame?.(unit({ reply: 'ready', audio: { id: 0, samples: 100, last: false } }));
    expect(r.events.lines).toEqual([{ id: 0, event: 'started', firstSoundMs: 900 }]);
  });

  test('a hush before the stream opened drops the held lines and sends nothing for them', () => {
    const r = rig();
    r.handle.speak('First.');
    r.handle.hush();
    expect(r.sent).toEqual([]);
    r.listeners().onOpen?.();
    expect(r.sent).toHaveLength(1);
    expect(JSON.parse(r.sent[0] as string)).toMatchObject({ t: 'start' });
  });

  test('V4: drop sends one fixed-size frame per line nobody has heard, and the sound of a dropped line is not played', () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.handle.speak('First.');
    r.handle.speak('Step one.');
    r.handle.drop([1]);
    const frames = r.sent.filter(
      (frame): frame is string => typeof frame === 'string' && frame.length === SPEAK_FRAME_BYTES,
    );
    expect(frames.map(frame => decodeLineFrame(frame)).at(-1)).toEqual({ t: 'drop', id: 1 });
    expect(frames.at(-1)).toBe(encodeDropFrame(1));
    // The machine may have made it already: its sound is ignored, and no event says it was heard.
    r.listeners().onFrame?.(unit({ reply: 'ready', audio: { id: 1, samples: 10, last: true } }));
    expect(r.played).toHaveLength(0);
    expect(r.events.lines).toEqual([]);
  });

  test('V4: a line already heard from is not dropped, and a held line that is dropped is never sent', () => {
    const r = rig();
    r.handle.speak('Held, then dropped.');
    r.handle.drop([0]);
    r.listeners().onOpen?.();
    expect(r.sent).toHaveLength(1); // only the start record
    r.handle.speak('Heard.');
    r.listeners().onFrame?.(unit({ reply: 'ready', audio: { id: 1, samples: 10, last: false } }));
    const before = r.sent.length;
    r.handle.drop([1]);
    expect(r.sent).toHaveLength(before);
  });

  test('a stream that did not ask sends nothing for speak', () => {
    const r = rig({ reply: false });
    expect(r.handle.speak('Hello.')).toEqual([]);
  });

  test('the voice state is reported when it changes, and sound is played as it arrives', () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.listeners().onFrame?.(unit({ reply: 'loading' }));
    r.listeners().onFrame?.(unit({ reply: 'loading' }));
    r.listeners().onFrame?.(unit({ reply: 'ready' }));
    expect(r.events.replies).toEqual(['loading', 'ready']);
    r.handle.speak('Hello.');
    r.advance(1_800);
    r.listeners().onFrame?.(unit({ reply: 'ready', audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: false } }));
    r.listeners().onFrame?.(unit({ reply: 'ready', audio: { id: 0, samples: 100, last: true } }));
    expect(r.played).toEqual([REPLY_AUDIO_SAMPLES, 100]);
    expect(r.events.lines).toEqual([
      { id: 0, event: 'started', firstSoundMs: 1_800 },
      { id: 0, event: 'finished' },
    ]);
  });

  test('the estimated word starts of a piece are handed on with where the piece sits in the line, and a caption with none is not', () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.listeners().onFrame?.(
      unit({ reply: 'ready', line: { id: 0, offset: 0, total: 13, text: 'Fix the build', wordsMs: [0, 257, 514] } }),
    );
    r.listeners().onFrame?.(unit({ reply: 'ready', line: { id: 0, offset: 14, total: 30, text: 'and run' } }));
    expect(r.events.words).toEqual([{ id: 0, offset: 0, text: 'Fix the build', wordsMs: [0, 257, 514] }]);
  });

  test('a line the machine could not speak is reported failed with its code, even when no sound came', () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.handle.speak('Hello.');
    r.listeners().onFrame?.(
      unit({ reply: 'ready', audio: { id: 0, samples: 0, last: true, failed: 'reply_voice_failed' } }),
    );
    expect(r.events.lines).toEqual([{ id: 0, event: 'failed', code: 'reply_voice_failed' }]);
    expect(r.played).toHaveLength(0);
  });

  test('a sound for a line this browser never sent still plays and is reported, without a first-sound time', () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.listeners().onFrame?.(unit({ audio: { id: 9, samples: 10, last: true } }));
    expect(r.events.lines).toEqual([
      { id: 9, event: 'started' },
      { id: 9, event: 'finished' },
    ]);
  });

  test('a unit of the small size on a stream that asked for the larger is a protocol error that ends the stream', () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.listeners().onFrame?.(downUnit({ nonce: NONCE }));
    // A short unit is held until the rest of a unit arrives: it is the size, not the content, that is the contract.
    expect(r.events.ended).toHaveLength(0);
    r.listeners().onFrame?.(new Uint8Array(REPLY_AUDIO_SAMPLES * 2 + 1_024).fill(255));
    expect(r.events.ended).toEqual(
      [{ code: STREAM_CLOSES.protocol.code }].map(entry => expect.objectContaining(entry)),
    );
  });

  test('the sound stops the moment the stream ends, however it ends', () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.handle.stop();
    expect(r.stops()).toBe(1);
    expect(r.handle.speak('late')).toEqual([]);
  });
});

describe('hush (barge-in) on the browser end', () => {
  test('silences the sound at once, tells the machine in one fixed-size frame, and ignores the sound of lines sent before it', () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.handle.speak('First.');
    r.handle.speak('Second.');
    r.listeners().onFrame?.(unit({ reply: 'ready', audio: { id: 0, samples: 100, last: false } }));
    expect(r.played).toHaveLength(1);
    r.handle.hush();
    expect(r.stops()).toBe(1);
    const frames = r.sent.filter(
      (frame): frame is string => typeof frame === 'string' && frame.length === SPEAK_FRAME_BYTES,
    );
    expect(decodeLineFrame(frames.at(-1) ?? '')).toEqual({ t: 'hush' });
    // Sound already on the wire for lines 0 and 1 is dropped, with no event for it.
    const events = r.events.lines.length;
    r.listeners().onFrame?.(unit({ reply: 'ready', audio: { id: 0, samples: 100, last: true } }));
    r.listeners().onFrame?.(unit({ reply: 'ready', audio: { id: 1, samples: 100, last: true } }));
    expect(r.played).toHaveLength(1);
    expect(r.events.lines).toHaveLength(events);
    // A line sent after the hush is heard as usual.
    const next = r.handle.speak('After.');
    expect(next).toEqual([{ id: 2, text: 'After.' }]);
    r.listeners().onFrame?.(unit({ reply: 'ready', audio: { id: 2, samples: 100, last: true } }));
    expect(r.played).toHaveLength(2);
  });

  test('V2: the sound is played under the id of its line, so the player can say which line the ears are in', () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.handle.speak('First.');
    r.listeners().onFrame?.(unit({ reply: 'ready', audio: { id: 0, samples: 100, last: true } }));
    expect(r.playedFor).toEqual([0]);
  });

  test('V3: interrupt (the person stopped it) is a hush that carries where their ears were; a plain hush carries nothing', () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.handle.speak('First.');
    r.hearing({ id: 0, samples: 1_234 });
    r.handle.interrupt();
    const frames = (): string[] =>
      r.sent.filter((frame): frame is string => typeof frame === 'string' && frame.length === SPEAK_FRAME_BYTES);
    expect(decodeLineFrame(frames().at(-1) ?? '')).toEqual({ t: 'hush', cut: { id: 0, samples: 1_234 } });
    expect(r.stops()).toBe(1);
    r.handle.hush();
    expect(decodeLineFrame(frames().at(-1) ?? '')).toEqual({ t: 'hush' });
  });

  test(`a voiced stop (a "Stop." judged the person's) names its turn in the hush; a tap after it names none`, () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.handle.speak('First.');
    r.hearing({ id: 0, samples: 1_234 });
    const frames = (): string[] =>
      r.sent.filter((frame): frame is string => typeof frame === 'string' && frame.length === SPEAK_FRAME_BYTES);
    r.handle.voiced(7, () => r.handle.interrupt());
    expect(decodeLineFrame(frames().at(-1) ?? '')).toEqual({ t: 'hush', cut: { id: 0, samples: 1_234 }, turn: 7 });
    r.handle.speak('Second.');
    r.handle.interrupt();
    expect(decodeLineFrame(frames().at(-1) ?? '')).toEqual({ t: 'hush', cut: { id: 0, samples: 1_234 } });
    r.handle.voiced(8, () => r.handle.hush()); // a plain hush (a reading replaced) is never a person's stop
    expect(decodeLineFrame(frames().at(-1) ?? '')).toEqual({ t: 'hush' });
  });

  test('V3: nothing has played yet is "nothing heard", not "no position"', () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.handle.speak('First.');
    r.hearing(undefined);
    r.handle.interrupt();
    const last = r.sent.filter((frame): frame is string => typeof frame === 'string').at(-1) ?? '';
    expect(decodeLineFrame(last)).toEqual({ t: 'hush', cut: { id: 0, samples: 0 } });
  });

  test("V4: interrupt with the words the device's own voice said sends them, not the machine player's position", () => {
    const r = rig();
    r.listeners().onOpen?.();
    r.hearing({ id: 0, samples: 1_234 });
    r.handle.interrupt({ heard: 'First sentence.', notHeard: 'Second one.' });
    const last = r.sent.filter((frame): frame is string => typeof frame === 'string').at(-1) ?? '';
    expect(decodeLineFrame(last)).toEqual({ t: 'hush', cut: { heard: 'First sentence.', notHeard: 'Second one.' } });
    // The frame is the one fixed size every text frame has.
    expect(last).toHaveLength(SPEAK_FRAME_BYTES);
  });

  test('a stream that did not ask for the reply voice sends nothing for a hush', () => {
    const r = rig({ reply: false });
    r.listeners().onOpen?.();
    const before = r.sent.length;
    r.handle.hush();
    expect(r.sent).toHaveLength(before);
  });
});

describe('what barge-in hears of the microphone', () => {
  test('every unit as it is sent, exactly as the microphone made it (the microphone makes the silence of a mute)', async () => {
    const sent: (string | Uint8Array)[] = [];
    let listeners!: PluginSocketListeners;
    let feed!: (unit: MicUnit) => void;
    const heard: Int16Array[] = [];
    const client = {
      socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
        listeners = given;
        return { send: (frame: string | Uint8Array) => void sent.push(frame), close: () => undefined } as PluginSocket;
      },
    };
    const mic: MicSource = {
      start: async next => {
        feed = next;
      },
      setMuted: () => undefined,
      stop: () => undefined,
    };
    const handle = openVoiceStream(
      client,
      { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'chat', ferretId: 'f', session: 'vm-test-session' },
      mic,
      {
        onSnapshot: () => undefined,
        onWords: () => undefined,
        onEnded: () => undefined,
        onMicFailed: () => undefined,
      },
      { muted: false, onMicUnit: samples => void heard.push(samples) },
    );
    listeners.onOpen?.();
    await Promise.resolve();
    feed(micUnit(9));
    handle.setMuted(true);
    feed({ samples: new Int16Array(UNIT_SAMPLES), packet: micUnit(0).packet });
    expect(heard.map(samples => samples[0])).toEqual([9, 0]);
  });
});

describe('the silent microphone', () => {
  test('sends a unit of zeros every 40 ms and stops when told', async () => {
    const clock = installManualClock();
    const units: MicUnit[] = [];
    // The one packet is silence encoded once, by whatever encoder the class has.
    const mic = silentMic(async () => ({
      engine: 'wasm',
      encode: async () => Uint8Array.of(7, 7, 7),
      close: () => undefined,
    }));
    await mic.start(
      unit => void units.push(unit),
      'clean',
      () => undefined,
    );
    await advanceBy(clock, 130);
    mic.stop();
    mic.stop();
    const count = units.length;
    expect(count).toBeGreaterThanOrEqual(2);
    expect(
      units.every(
        each => each.samples.length === 640 && each.samples.every(sample => sample === 0) && each.packet[0] === 7,
      ),
    ).toBe(true);
    await advanceBy(clock, 100);
    clock.restore();
    expect(units).toHaveLength(count);
  });
});

describe('lines wait for the reply route to settle (fix round 3)', () => {
  const open = (ready: (() => Promise<void> | null) | undefined) => {
    const sent: (string | Uint8Array)[] = [];
    let listeners!: PluginSocketListeners;
    const client = {
      socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
        listeners = given;
        return { send: (frame: string | Uint8Array) => void sent.push(frame), close: () => undefined };
      },
    };
    const player: ReplyPlayer = {
      position: () => undefined,
      play: () => undefined,
      stop: () => undefined,
      remainingMs: () => 0,
      close: () => undefined,
      ...(ready === undefined ? {} : { ready }),
    };
    const handle = openVoiceStream(
      client,
      { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test', reply: 'machine' },
      { start: async () => undefined, setMuted: () => undefined, stop: () => undefined },
      {
        onSnapshot: () => undefined,
        onWords: () => undefined,
        onEnded: () => undefined,
        onMicFailed: () => undefined,
      },
      { player },
    );
    const speaks = (): number =>
      sent.filter(frame => typeof frame === 'string' && frame.length === SPEAK_FRAME_BYTES).length;
    return { handle, listeners: () => listeners, speaks };
  };

  test('a line waiting for the stream is not sent while the route settles, and goes when it has', async () => {
    let settle!: () => void;
    const r = open(() => new Promise<void>(resolve => (settle = resolve)));
    r.handle.speak('Hello.'); // before the stream opens
    r.listeners().onOpen?.();
    r.handle.speak('And more.'); // after it opened, still before the route settled
    expect(r.speaks()).toBe(0);
    settle();
    await Promise.resolve();
    await Promise.resolve();
    expect(r.speaks()).toBe(2);
    r.handle.speak('Later.');
    expect(r.speaks()).toBe(3);
  });

  test('a stream that ends while the route settles never sends them', async () => {
    let settle!: () => void;
    const r = open(() => new Promise<void>(resolve => (settle = resolve)));
    r.handle.speak('Hello.');
    r.listeners().onOpen?.();
    r.handle.stop();
    settle();
    await Promise.resolve();
    await Promise.resolve();
    expect(r.speaks()).toBe(0);
  });

  test('Direct (no pending route): lines go in the very same turn the stream opens, as they always did', () => {
    for (const ready of [undefined, () => null]) {
      const r = open(ready);
      r.handle.speak('Hello.');
      r.listeners().onOpen?.();
      expect(r.speaks()).toBe(1);
    }
  });
});
