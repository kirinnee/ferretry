import { turnsOver } from '../../support/daemon/turns.ts';
import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import {
  REPLY_AUDIO_SAMPLES,
  UNIT_SAMPLES,
  SPEAK_QUEUE_MAX,
  STREAM_CLOSES,
  type StreamSnapshot,
  VoiceEngineError,
  decodeDownlinkUnit,
  encodeDropFrame,
  encodeHushFrame,
  encodeSpeakFrame,
  downlinkUnitBytesOf,
} from '../../../contract/index.ts';
import { VoiceStream, type StreamParts } from '../../../daemon/lib/stream/session.ts';
import { createPace } from '../../../daemon/lib/stream/pace.ts';
import type { PluginSocketListeners } from '@ferretry/kernel/manifest';
import type { PacketDecoder } from '../../../app/lib/stream/opus-decoder.ts';
import { silentMic } from '../../../app/lib/stream/mic-source.ts';
import { createReplyPlayer, type PlayerContext } from '../../../app/lib/stream/reply-player.ts';
import { openVoiceStream } from '../../../app/lib/stream/voice-stream.ts';
import { fakeCodecs, uplink } from '../../support/daemon/stream-codec.ts';
import { nextTurn } from '../../support/turns.ts';
import { decodedOnce } from '../../support/daemon/decoded.ts';

/** The unit every stream of the class sends, whatever it asked for. */
const UNIT = downlinkUnitBytesOf('clean');
/** What the fake codec put in a packet: the first sample of the 40 ms frame it was made from. */
const firstSample = (packet: Uint8Array | undefined): number | undefined =>
  packet === undefined ? undefined : new DataView(packet.buffer, packet.byteOffset).getInt16(0, true);

const settle = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) await nextTurn();
};

/** 0.1 s of sound per character, at level 0.5: the length of a made line is easy to read off its text. */
const sound = (text: string, perChar = 1_600): Float32Array => new Float32Array(text.length * perChar).fill(0.5);

interface Fake {
  state: 'ready' | 'not_installed';
  warmFails: boolean;
  /** The voice never finishes loading. */
  warmHangs?: boolean;
  /** While set, the load waits for it. */
  warmGate?: Promise<void>;
  /** Set once the voice was asked to load. */
  warmed?: true;
  /** A voice still ending from before: its end (default: none). */
  freed?: Promise<void>;
  spoken: string[];
  /** How many times the stream asked the voice to stay loaded, and how many times it let go. */
  held: number;
  released: number;
  /** While set, `speak` waits for it. */
  gate?: Promise<void>;
  failOn?: string;
  /** Work (ms) the voice spends on a text: default 100. A test sets it to say how fast the voice is against its own speech. */
  speakMsOf?: (text: string) => number;
  /** From the call with this index (0 is the first) the voice waits for `until` before it answers. */
  gateFrom?: { readonly call: number; readonly until: Promise<void> };
  /** Samples a character takes (default 1,600: a tenth of a second). */
  samplesPerChar?: number;
  /** How much sound `speak` makes for a text, when a test needs a length the 0.1 s per character cannot give. */
  soundOf?: (text: string) => Float32Array;
}

async function rig(
  options: {
    reply?: 'fake' | 'none';
    spotter?: StreamParts['spotter'];
    ready?: boolean;
    start?: object;
    fake?: Partial<Fake>;
    logged?: string[];
    logs?: { message: string; fields?: Record<string, string | number | boolean> | undefined }[];
    pace?: StreamParts['pace'];
  } = {},
) {
  const clock = fixedClock();
  const frames: Uint8Array[] = [];
  /** When (clock ms) each frame was sent: the time the phone received it. */
  const frameTimes: number[] = [];
  const closes: { code: number; reason: string }[] = [];
  const fake: Fake = {
    state: options.ready === false ? 'not_installed' : 'ready',
    warmFails: false,
    spoken: [],
    held: 0,
    released: 0,
    ...options.fake,
  };
  /** What the socket still holds: a suite raises it to say the phone is not keeping up. */
  const backlog = { bytes: 0 };
  const downstream: SocketDownstream = {
    send(frame) {
      frames.push(frame as Uint8Array);
      frameTimes.push(clock.nowMs());
      return (frame as Uint8Array).byteLength;
    },
    close(code, reason) {
      closes.push({ code, reason });
    },
    bufferedBytes: () => backlog.bytes,
  };
  let counter = 0;
  const reply: StreamParts['reply'] =
    options.reply === 'none'
      ? undefined
      : {
          view: async () => ({ state: fake.state }) as Awaited<ReturnType<NonNullable<StreamParts['reply']>['view']>>,
          freed: async () => await fake.freed,
          warm: async () => {
            fake.warmed = true;
            await fake.warmGate;
            if (fake.warmHangs === true) await new Promise<never>(() => undefined);
            if (fake.warmFails) throw new VoiceEngineError('no_memory', 'no memory');
          },
          hold: () => {
            fake.held += 1;
            return () => {
              fake.released += 1;
            };
          },
          speak: async text => {
            fake.spoken.push(text);
            await fake.gate;
            if (fake.gateFrom !== undefined && fake.spoken.length - 1 >= fake.gateFrom.call) await fake.gateFrom.until;
            if (fake.failOn !== undefined && text.includes(fake.failOn)) throw new Error('speak crashed');
            return {
              samples: (fake.soundOf ?? ((t: string) => sound(t, fake.samplesPerChar)))(text),
              speakMs: fake.speakMsOf?.(text) ?? 100,
            };
          },
        };
  let ended = 0;
  const codecs = fakeCodecs();
  const stream = new VoiceStream({
    codecs,
    engine: {
      detectSpeech: async () => [],
      openTurn: turnsOver(async () => ({ text: '', decodeMs: 0, realTimeFactor: 0 })),
    },
    reply,
    ...(options.pace === undefined ? {} : { pace: options.pace }),
    spotter: options.spotter,
    clock,
    downstream,
    streamId: 's1',
    nonce: () => `${(counter++).toString(16).padStart(16, '0')}`,
    send: undefined,
    mayChat: () => true,
    resolveFerret: async reference => reference,
    recordSent: () => undefined,
    claimFerret: () => () => undefined,
    onEnd: () => {
      ended += 1;
    },
    log: {
      info: (message, fields) => {
        options.logged?.push(message);
        options.logs?.push({ message, fields });
      },
    },
  });
  await stream.open();
  stream.fromClient(
    JSON.stringify(
      options.start ?? { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test', reply: 'machine' },
    ),
  );
  let echo: string | undefined;
  const units = decodedOnce(frames, frame => {
    const { snapshot, packets } = decodeDownlinkUnit('clean', frame);
    return { snapshot, packets, samples: (snapshot.audio?.samples ?? 0) + (snapshot.audio?.next?.samples ?? 0) };
  });
  return {
    clock,
    frames,
    frameTimes,
    closes,
    stream,
    fake,
    codecs,
    backlog,
    units,
    get ended() {
      return ended;
    },
    speak: (id: number, text: string) => stream.fromClient(encodeSpeakFrame({ t: 'speak', id, text })),
    hush: () => stream.fromClient(encodeHushFrame()),
    drop: (id: number) => stream.fromClient(encodeDropFrame(id)),
    /** The phone: one 40 ms silent unit per call for `ms`, echoing the newest nonce. */
    async run(ms: number) {
      for (let at = 0; at < ms; at += 40) {
        await clock.advance(40);
        const latest = frames.at(-1);
        if (latest !== undefined) echo = (units().at(-1) as { snapshot: StreamSnapshot }).snapshot.nonce;
        stream.fromClient(uplink('clean', { echo }));
        if (at % 200 === 160) await settle();
      }
      await settle();
    },
    audio: () => units().filter(unit => unit.snapshot.audio !== undefined),
  };
}

const SESSION = 'vm-test-session';

describe('the voice stream: the keyword spotter', () => {
  /** A port that hears every unit and answers the hit it is given, once. */
  const portFake = () => {
    const port = {
      fed: 0,
      resets: 0,
      closed: false,
      hit: undefined as { keyword: string; agoS: number } | undefined,
      async feed() {
        port.fed += 1;
        const hit = port.hit;
        port.hit = undefined;
        return hit;
      },
      async reset() {
        port.resets += 1;
      },
      close() {
        port.closed = true;
      },
    };
    return port;
  };

  test('hears the uplink only while the reply plays, and a loud keyword with no turn open is a bare stop of its own', async () => {
    const port = portFake();
    const r = await rig({ spotter: async () => port });
    await r.run(600);
    expect(port.fed).toBe(0);
    r.speak(0, 'Hello there my friend, how are you doing today?');
    await r.run(2_800);
    expect(port.fed).toBeGreaterThan(0);
    port.hit = { keyword: 'STOP', agoS: 0.04 };
    await r.clock.advance(40);
    const latest = r.units().at(-1)?.snapshot.nonce;
    r.stream.fromClient(uplink('clean', { loud: true, echo: latest }));
    await settle();
    const last = r.units().at(-1)?.snapshot;
    expect(last?.last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    expect(last?.words?.text).toBe('Stop.');
    r.stream.close();
    expect(port.closed).toBe(true);
  });

  test('a keyword over quiet sound, with no turn open, cuts nothing', async () => {
    const port = portFake();
    const r = await rig({ spotter: async () => port });
    await r.run(600);
    r.speak(0, 'Hello there my friend, how are you doing today?');
    await r.run(2_800);
    port.hit = { keyword: 'STOP', agoS: 0.04 };
    await r.run(200);
    expect(r.units().at(-1)?.snapshot.last).toBeUndefined();
  });

  test('a stream that ended before the spotter opened does not keep it', async () => {
    const port = portFake();
    let open: (value: typeof port) => void = () => undefined;
    const r = await rig({ spotter: () => new Promise(resolve => (open = resolve)) });
    await r.run(600);
    r.stream.close();
    open(port);
    await settle();
    expect(port.closed).toBe(true);
  });
});

describe('the voice stream: the reply voice', () => {
  test('a stream that asks gets the larger unit from its very first one, and learns the voice is loading, then ready', async () => {
    const r = await rig();
    expect(r.frames[0]?.byteLength).toBe(UNIT);
    expect(r.units()[0]?.snapshot.reply).toBe('loading');
    await r.run(600);
    expect(r.frames.every(frame => frame.byteLength === UNIT)).toBe(true);
    expect(r.units().at(-1)?.snapshot.reply).toBe('ready');
    // Nothing is being said, so every audio slot is empty and no unit names a line.
    expect(r.units().every(unit => unit.samples === 0 && unit.snapshot.audio === undefined)).toBe(true);
  });

  test('a stream that asks keeps the voice loaded for as long as it is open, and lets go once when it ends', async () => {
    const r = await rig();
    await r.run(600);
    expect(r.fake.held).toBe(1);
    expect(r.fake.released).toBe(0);
    r.stream.close();
    r.stream.close();
    expect(r.fake.released).toBe(1);
  });

  test('a stream that does not ask for the voice holds nothing', async () => {
    const r = await rig({ start: { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' } });
    await r.run(200);
    r.stream.close();
    expect(r.fake.held).toBe(0);
    expect(r.fake.released).toBe(0);
  });

  test('a stream that does not ask keeps the small unit, says nothing of a voice, and may not send a line', async () => {
    const r = await rig({ start: { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' } });
    await r.run(400);
    // One unit size per class, whether or not the stream asked for the voice: the audio area is just empty.
    expect(r.frames.every(frame => frame.byteLength === UNIT)).toBe(true);
    expect(r.units().every(unit => unit.snapshot.reply === undefined && unit.packets.length === 0)).toBe(true);
    r.speak(0, 'Hello.');
    expect(r.closes).toEqual([STREAM_CLOSES.protocol]);
  });

  test('nothing is sent before the start record, so no unit can be the wrong size', async () => {
    const clock = fixedClock();
    const frames: Uint8Array[] = [];
    const stream = new VoiceStream({
      codecs: fakeCodecs(),
      engine: {
        detectSpeech: async () => [],
        openTurn: turnsOver(async () => ({ text: '', decodeMs: 0, realTimeFactor: 0 })),
      },
      clock,
      downstream: {
        send: frame => (frames.push(frame as Uint8Array), 0),
        close: () => undefined,
        bufferedBytes: () => 0,
      },
      streamId: 's',
      nonce: () => '0000000000000001',
      send: undefined,
      mayChat: () => true,
      resolveFerret: async reference => reference,
      recordSent: () => undefined,
      claimFerret: () => () => undefined,
      onEnd: () => undefined,
      log: { info: () => undefined },
    });
    await stream.open();
    await clock.advance(1_000);
    expect(frames).toHaveLength(0);
    stream.fromClient(JSON.stringify({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' }));
    expect(frames).toHaveLength(1);
  });

  test('a line is spoken: its sound arrives 200 ms at a time, in order, ending with last, at the level it was made', async () => {
    const r = await rig();
    await r.run(400);
    // 12 characters = 1.2 s = 19,200 samples = six slots exactly.
    r.speak(0, 'Hello there.');
    await r.run(1_800);
    const audio = r.audio();
    expect(audio.map(unit => unit.snapshot.audio?.id)).toEqual(Array(6).fill(0));
    expect(audio.map(unit => unit.samples)).toEqual(Array(6).fill(REPLY_AUDIO_SAMPLES));
    expect(audio.map(unit => unit.snapshot.audio?.last)).toEqual([false, false, false, false, false, true]);
    expect(firstSample(audio[0]?.packets[0])).toBe(Math.round(0.5 * 32767));
    expect(r.fake.spoken).toEqual(['Hello there.']);
  });

  test('the first sound after a silence goes down at once, not at the next tick; a line made while sound plays still waits for its tick', async () => {
    const text = 'Hello there, this is a test now';
    const r = await rig();
    await r.run(400);
    const before = r.frames.length;
    // 3.1 s = 77.5 frames. Nothing is playing and nothing is queued: the first unit with sound goes out in this very turn.
    r.speak(0, text);
    r.speak(1, text);
    await settle();
    expect(r.frames.length).toBe(before + 1);
    expect(r.audio()).toHaveLength(1);
    expect(r.audio()[0]?.samples).toBe(REPLY_AUDIO_SAMPLES);
    // The second line is made while the first plays: its first sound is not early, it goes with the ticks.
    await r.run(200);
    expect(r.frames.length).toBe(before + 1 + 1);
    // The ticks go on as ever: the sound of both lines is whole and in order.
    await r.run(6_400);
    const audio = r.audio();
    expect(audio.reduce((sum, unit) => sum + unit.samples, 0)).toBe(2 * text.length * 1_600);
    r.stream.close();
  });

  test('a long line is made in pieces, and its sound is packed so no slot but the last is part empty', async () => {
    const logged: string[] = [];
    const r = await rig({ logged });
    await r.run(400);
    // Two clauses: "I found the bug," (16 chars) and "it was a missing await in the send path." (40 chars), 0.1 s a char.
    r.speak(3, 'I found the bug, it was a missing await in the send path.');
    // 5.6 s of sound, sent at the speed it plays.
    await r.run(6_400);
    expect(r.fake.spoken).toEqual(['I found the bug,', 'it was a missing await in the send path.']);
    const audio = r.audio();
    expect(audio.every(unit => unit.snapshot.audio?.id === 3)).toBe(true);
    expect(audio.slice(0, -1).every(unit => unit.samples === REPLY_AUDIO_SAMPLES)).toBe(true);
    expect(audio.at(-1)?.snapshot.audio?.last).toBe(true);
    const total = audio.reduce((sum, unit) => sum + unit.samples, 0);
    expect(total).toBe((16 + 40) * 1_600);
    // The log says how long each piece took and lasted, in numbers only.
    expect(logged.filter(message => message === 'voice.stream.spoke')).toHaveLength(2);
  });

  test('two lines are spoken in order, and a line that ends part way through a unit hands the rest of it to the next line', async () => {
    const r = await rig();
    await r.run(400);
    // 9 characters = 0.9 s = 14,400 samples: four full units and a fifth of 1,600 samples (three frames), so two frames are free.
    r.speak(0, 'Hi there.');
    r.speak(1, 'And another.');
    await r.run(3_000);
    const audio = r.audio();
    const ends = audio.find(unit => unit.snapshot.audio?.last === true);
    expect(ends?.snapshot.audio).toMatchObject({ id: 0, samples: 1_600, last: true });
    expect(ends?.snapshot.audio?.next).toMatchObject({ id: 1, last: false });
    expect(ends?.packets).toHaveLength(5);
    // Every unit but the last is a whole 200 ms of sound: nothing of the downlink's pace is lost at a line boundary.
    for (const unit of audio.slice(0, -1)) expect(unit.packets).toHaveLength(5);
    expect(
      audio.filter(unit => unit.snapshot.audio?.last === true || unit.snapshot.audio?.next?.last === true),
    ).toHaveLength(2);
    expect(audio.reduce((sum, unit) => sum + unit.samples, 0)).toBe((9 + 12) * 1_600);
  });

  test('two lines of one reply reach the ear back to back: the pause between them is under 150 ms', async () => {
    // A character is 640 samples, so each line of six is a unit and a frame: it ends 40 ms into a unit, and a unit left part empty would cost the
    // downlink's pace 160 ms at every boundary.
    const r = await rig({ fake: { samplesPerChar: UNIT_SAMPLES } });
    await r.run(400);
    for (let id = 0; id < 8; id += 1) r.speak(id, 'Hi all');
    await r.run(4_000);
    // The phone: the real client and the real player over every frame the stream sent, each on the clock it was sent at.
    const clock = { now: 0 };
    const started: { at: number; seconds: number }[] = [];
    const context: PlayerContext = {
      get currentTime() {
        return clock.now;
      },
      state: 'running',
      destination: {},
      resume: async () => undefined,
      close: async () => undefined,
      createBuffer: (_channels, length, rate) =>
        ({ duration: length / rate, copyToChannel: () => undefined }) as unknown as ReturnType<
          PlayerContext['createBuffer']
        >,
      createBufferSource: () => {
        const source = {
          buffer: undefined as unknown,
          connect: () => undefined,
          onended: null as (() => void) | null,
          start: (at: number) => void started.push({ at, seconds: (source.buffer as { duration: number }).duration }),
          stop: () => undefined,
        };
        return source;
      },
    };
    const decoder: PacketDecoder = {
      engine: 'wasm',
      decode: async () => new Float32Array(UNIT_SAMPLES),
      close: () => undefined,
    };
    const player = createReplyPlayer(context, async () => decoder);
    let listeners!: PluginSocketListeners;
    openVoiceStream(
      {
        socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
          listeners = given;
          return { send: () => undefined, close: () => undefined };
        },
      },
      { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test', reply: 'machine' },
      silentMic(),
      { onSnapshot: () => undefined, onWords: () => undefined, onEnded: () => undefined, onMicFailed: () => undefined },
      { player },
    );
    for (const [index, frame] of r.frames.entries()) {
      clock.now = (r.frameTimes[index] ?? 0) / 1_000;
      listeners.onFrame?.(frame);
      await settle();
    }
    expect(started.length).toBeGreaterThan(10);
    const gaps = started
      .slice(1)
      .map((piece, index) => piece.at - ((started[index]?.at ?? 0) + (started[index]?.seconds ?? 0)));
    expect(Math.max(...gaps)).toBeLessThan(0.15);
  });

  test('a cut stops the line in progress at once, and sound the machine still had in flight is never played (round 10)', async () => {
    const r = await rig({ fake: { samplesPerChar: UNIT_SAMPLES } });
    await r.run(400);
    for (let id = 0; id < 4; id += 1) r.speak(id, 'Hi all');
    await r.run(4_000);
    const clock = { now: 0 };
    const started: { at: number; seconds: number }[] = [];
    /** How many of the sources that were started have been stopped, and when (the phone's clock). */
    const stops: number[] = [];
    const context: PlayerContext = {
      get currentTime() {
        return clock.now;
      },
      state: 'running',
      destination: {},
      resume: async () => undefined,
      close: async () => undefined,
      createBuffer: (_channels, length, rate) =>
        ({ duration: length / rate, copyToChannel: () => undefined }) as unknown as ReturnType<
          PlayerContext['createBuffer']
        >,
      createBufferSource: () => {
        const source = {
          buffer: undefined as unknown,
          connect: () => undefined,
          onended: null as (() => void) | null,
          start: (at: number) => void started.push({ at, seconds: (source.buffer as { duration: number }).duration }),
          stop: () => void stops.push(clock.now),
        };
        return source;
      },
    };
    const decoder: PacketDecoder = {
      engine: 'wasm',
      decode: async () => new Float32Array(UNIT_SAMPLES),
      close: () => undefined,
    };
    const player = createReplyPlayer(context, async () => decoder);
    let listeners!: PluginSocketListeners;
    const handle = openVoiceStream(
      {
        socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
          listeners = given;
          return { send: () => undefined, close: () => undefined };
        },
      },
      { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test', reply: 'machine' },
      silentMic(),
      { onSnapshot: () => undefined, onWords: () => undefined, onEnded: () => undefined, onMicFailed: () => undefined },
      { player },
    );
    // The person cuts in a second into the reply: the line in progress and everything scheduled behind it stops in that call.
    const firstAt = r.frameTimes[r.frames.findIndex((_, index) => r.units()[index]?.snapshot.audio !== undefined)] ?? 0;
    const cutAt = firstAt + 1_000;
    let cutStartedCount = -1;
    let cutClock = 0;
    for (const [index, frame] of r.frames.entries()) {
      const at = r.frameTimes[index] ?? 0;
      if (cutStartedCount < 0 && at >= cutAt) {
        clock.now = at / 1_000;
        cutClock = clock.now;
        handle.interrupt();
        cutStartedCount = started.length;
      }
      clock.now = at / 1_000;
      listeners.onFrame?.(frame);
      await settle();
    }
    expect(cutStartedCount).toBeGreaterThan(1);
    // Every source the player had started was stopped, within 150 ms of the cut (the same call, in fact).
    expect(stops.length).toBeGreaterThanOrEqual(cutStartedCount);
    expect(stops.every(at => at - cutClock < 0.15)).toBe(true);
    // The machine kept sending (its hush frame had not arrived): none of that sound, made before the cut, is played.
    expect(started.length).toBe(cutStartedCount);
  });

  test('the first sentence reaches the wire while the second sentence is still being made', async () => {
    const r = await rig();
    await r.run(400);
    let release: (() => void) | undefined;
    // Every speak waits on the gate it saw at entry. Resolve the first, and hold the second indefinitely.
    r.fake.gate = new Promise<void>(resolve => {
      release = resolve;
    });
    r.speak(0, 'Let me check the failing test. I will report the result shortly.');
    await settle();
    r.fake.gate = new Promise<void>(() => undefined);
    release?.();
    await r.run(600);
    expect(r.fake.spoken).toEqual(['Let me check the failing test.', 'I will report the result shortly.']);
    expect(r.audio().some(unit => unit.samples > 0)).toBe(true);
    expect(r.audio().every(unit => unit.snapshot.audio?.last === false)).toBe(true);
    r.stream.close();
  });

  test('a long first sentence sends its first clause while its tail is still being made', async () => {
    const r = await rig();
    await r.run(400);
    let release: (() => void) | undefined;
    let releaseTail: (() => void) | undefined;
    r.fake.gate = new Promise<void>(resolve => {
      release = resolve;
    });
    r.speak(0, 'I looked through the logs and the build failed because one dependency was missing.');
    await settle();
    r.fake.gate = new Promise<void>(resolve => {
      releaseTail = resolve;
    });
    release?.();
    await r.run(600);
    try {
      // The first piece is made and sent; the second is being made (held at the gate), the third not yet asked for.
      expect(r.fake.spoken).toEqual(['I looked through the logs', 'and the build failed']);
      expect(r.audio().some(unit => unit.samples > 0)).toBe(true);
      expect(r.audio().every(unit => unit.snapshot.audio?.last === false)).toBe(true);
    } finally {
      r.stream.close();
      releaseTail?.();
      await settle();
    }
  });

  test('a line that makes no sound (no letters) ends at once without failing', async () => {
    const r = await rig();
    await r.run(400);
    r.speak(0, '...');
    await r.run(600);
    expect(r.audio().map(unit => unit.snapshot.audio)).toEqual([{ id: 0, samples: 0, last: true }]);
    expect(r.fake.spoken).toEqual([]);
  });

  test('a voice that is not installed is said once, and every line is handed back as failed so the device reads it', async () => {
    const r = await rig({ ready: false });
    await r.run(400);
    expect(r.units().at(-1)?.snapshot.reply).toBe('absent');
    r.speak(0, 'Hello there.');
    await r.run(600);
    expect(r.audio().map(unit => unit.snapshot.audio)).toEqual([
      { id: 0, samples: 0, last: true, failed: 'reply_voice_absent' },
    ]);
    expect(r.fake.spoken).toEqual([]);
  });

  test('lines sent while the voice is still loading are handed back when it turns out to be absent', async () => {
    const r = await rig({ fake: { warmFails: true } });
    r.speak(0, 'First.');
    r.speak(1, 'Second.');
    await r.run(600);
    expect(r.units().at(-1)?.snapshot.reply).toBe('absent');
    expect(r.audio().map(unit => unit.snapshot.audio)).toEqual([
      { id: 0, samples: 0, last: true, failed: 'reply_voice_absent' },
      { id: 1, samples: 0, last: true, failed: 'reply_voice_absent' },
    ]);
  });

  test('a machine with no reply voice at all says absent', async () => {
    const r = await rig({ reply: 'none' });
    expect(r.units()[0]?.snapshot.reply).toBe('absent');
    r.speak(0, 'Hello.');
    await r.run(400);
    expect(r.audio()[0]?.snapshot.audio).toMatchObject({ id: 0, failed: 'reply_voice_absent' });
  });

  test('a line the voice could not make is failed, and the lines after it are still spoken', async () => {
    const r = await rig({ fake: { failOn: 'boom' } });
    await r.run(400);
    r.speak(0, 'Fine one.');
    r.speak(1, 'A boom happened.');
    r.speak(2, 'Fine again.');
    await r.run(4_000);
    const marks = r.audio().filter(unit => unit.snapshot.audio?.last === true);
    expect(marks.map(unit => [unit.snapshot.audio?.id, unit.snapshot.audio?.failed])).toEqual([
      [0, undefined],
      [1, 'reply_voice_failed'],
      [2, undefined],
    ]);
  });

  describe('a voice slower than its own speech never plays a line in pieces', () => {
    /** Two pieces: 16 and 40 characters, 0.1 s of sound a character. */
    const LINE = 'I found the bug, it was a missing await in the send path.';
    const gated = () => {
      let release: () => void = () => undefined;
      const until = new Promise<void>(resolve => {
        release = resolve;
      });
      return { gateFrom: { call: 1, until }, release };
    };

    test('slower than speech (2.5 s of work for 1 s of sound): the first piece waits for the second, and the line goes down whole', async () => {
      const { gateFrom, release } = gated();
      const r = await rig({ fake: { gateFrom, speakMsOf: t => t.length * 250 } });
      await r.run(400);
      r.speak(0, LINE);
      await r.run(1_000);
      // The first piece is made (and slow), the second is still being made: nothing has gone down.
      expect(r.fake.spoken).toHaveLength(2);
      expect(r.audio()).toHaveLength(0);
      release();
      await r.run(6_400);
      const audio = r.audio();
      expect(audio.every(unit => unit.snapshot.audio?.id === 0)).toBe(true);
      expect(audio.reduce((sum, unit) => sum + unit.samples, 0)).toBe(LINE.length * 1_600);
      expect(audio.at(-1)?.snapshot.audio?.last).toBe(true);
      r.stream.close();
    });

    test('faster than speech: the first piece goes down as soon as it is made, as it always did', async () => {
      const { gateFrom, release } = gated();
      const r = await rig({ fake: { gateFrom, speakMsOf: t => t.length * 30 } });
      await r.run(400);
      r.speak(0, LINE);
      await r.run(1_000);
      expect(r.audio().length).toBeGreaterThan(0);
      release();
      await r.run(6_400);
      expect(r.audio().reduce((sum, unit) => sum + unit.samples, 0)).toBe(LINE.length * 1_600);
      r.stream.close();
    });

    test('a voice already known to be slow in this daemon run holds the first piece of the next call at once, whatever the first piece measures', async () => {
      const pace = createPace();
      for (let index = 0; index < 4; index += 1) pace.note(2_500, 1_000);
      expect(pace.slow()).toBe(true);
      const { gateFrom, release } = gated();
      const r = await rig({ pace, fake: { gateFrom, speakMsOf: t => t.length * 30 } });
      await r.run(400);
      r.speak(0, LINE);
      await r.run(1_000);
      expect(r.audio()).toHaveLength(0);
      release();
      await r.run(6_400);
      expect(r.audio().reduce((sum, unit) => sum + unit.samples, 0)).toBe(LINE.length * 1_600);
      r.stream.close();
    });

    test('a piece that fails while the line is held fails the whole line: nothing of it was heard', async () => {
      const pace = createPace();
      for (let index = 0; index < 4; index += 1) pace.note(2_500, 1_000);
      const r = await rig({ pace, fake: { failOn: 'send path', speakMsOf: t => t.length * 250 } });
      await r.run(400);
      r.speak(0, LINE);
      r.speak(1, 'Fine again.');
      await r.run(8_000);
      const marks = r.audio().filter(unit => unit.snapshot.audio?.last === true);
      expect(marks.map(unit => [unit.snapshot.audio?.id, unit.snapshot.audio?.failed])).toEqual([
        [0, 'reply_voice_failed'],
        [1, undefined],
      ]);
      expect(r.audio().filter(unit => unit.snapshot.audio?.id === 0 && unit.samples > 0)).toHaveLength(0);
    });
  });

  test('a whole 60 s reading sent in one burst (24 lines) is made: none is refused as queue_full', async () => {
    const r = await rig();
    await r.run(400);
    for (let id = 0; id < 24; id += 1) r.speak(id, `Line number ${id}.`);
    await r.run(90_000);
    expect(r.audio().some(unit => unit.snapshot.audio?.failed !== undefined)).toBe(false);
    expect(r.audio().filter(unit => unit.snapshot.audio?.last === true)).toHaveLength(24);
  }, 60_000);

  test('a line past the queue is refused for that line only (the device does not read it) and the refusal is logged with its code', async () => {
    const logs: { message: string; fields?: Record<string, string | number | boolean> | undefined }[] = [];
    let release: (() => void) | undefined;
    const r = await rig({
      logs,
      fake: {
        gate: new Promise<void>(resolve => {
          release = resolve;
        }),
      },
    });
    await r.run(400);
    for (let id = 0; id < SPEAK_QUEUE_MAX + 3; id += 1) r.speak(id, `Line ${id}.`);
    await r.run(400);
    // The first line is being made (it left the queue), SPEAK_QUEUE_MAX wait behind it, and two more do not fit.
    const refused = r.audio().filter(unit => unit.snapshot.audio?.failed === 'queue_full');
    expect(refused.map(unit => unit.snapshot.audio?.id)).toEqual([SPEAK_QUEUE_MAX + 1, SPEAK_QUEUE_MAX + 2]);
    // Which refusal reached the phone is in the log, by code and line: never the words.
    const logged = logs.filter(line => line.message === 'voice.stream.line_refused');
    expect(logged.map(line => [line.fields?.line, line.fields?.code])).toEqual([
      [SPEAK_QUEUE_MAX + 1, 'queue_full'],
      [SPEAK_QUEUE_MAX + 2, 'queue_full'],
    ]);
    expect(JSON.stringify(logged)).not.toContain('Line ');
    release?.();
    await r.run(2_000);
  });

  test('it makes no more sound than can wait to be sent: a full backlog pauses the next line until some has gone', async () => {
    const r = await rig();
    await r.run(400);
    // Each line is 28 s of sound. Two make 56 s, past the 30 s allowance, so the third waits for some to be sent.
    const line = `${'a'.repeat(279)}.`;
    r.speak(0, line);
    r.speak(1, line);
    r.speak(2, line);
    await r.run(1_000);
    expect(r.fake.spoken).toEqual([line, line]);
    // 56 s of sound is waiting and it plays out at real time: after 20 s there are 36 s left, still past the allowance.
    await r.run(20_000);
    expect(r.fake.spoken).toEqual([line, line]);
    // After 30 s more only 6 s is left, so the third line is made.
    await r.run(10_000);
    expect(r.fake.spoken).toEqual([line, line, line]);
    await r.run(60_000);
    expect(
      r
        .audio()
        .filter(unit => unit.snapshot.audio?.last === true)
        .map(unit => unit.snapshot.audio?.id),
    ).toEqual([0, 1, 2]);
  }, 60_000);

  test('a stream that ends while a line is being made drops it without a word, and sends nothing after the end', async () => {
    let release: (() => void) | undefined;
    const r = await rig({
      fake: {
        gate: new Promise<void>(resolve => {
          release = resolve;
        }),
      },
    });
    await r.run(400);
    r.speak(0, 'Hello there.');
    await r.run(200);
    r.stream.close();
    const sent = r.frames.length;
    release?.();
    await settle();
    expect(r.frames).toHaveLength(sent);
    expect(r.ended).toBe(1);
  });

  test('a hush (barge-in) drops the lines not yet spoken and the sound not yet sent, and says nothing about it', async () => {
    const r = await rig();
    await r.run(400);
    r.speak(0, 'A long first line to speak.');
    r.speak(1, 'Second.');
    r.speak(2, 'Third.');
    await r.run(600);
    const before = r.audio().length;
    expect(before).toBeGreaterThan(0);
    r.hush();
    await r.run(3_000);
    // Not one more slot of sound, and no failure announced for the lines that were dropped.
    expect(r.audio()).toHaveLength(before);
    expect(r.units().some(unit => unit.snapshot.audio?.failed !== undefined)).toBe(false);
    expect(r.closes).toEqual([]);
    // The stream is still good: the next line is spoken as usual.
    r.speak(3, 'Back again.');
    await r.run(2_000);
    expect(
      r
        .audio()
        .slice(before)
        .some(unit => unit.snapshot.audio?.id === 3 && unit.snapshot.audio.last),
    ).toBe(true);
  });

  test('a hush logs whether the person cut it and how many lines it dropped (a count, never the words)', async () => {
    let release: (() => void) | undefined;
    const logs: { message: string; fields?: Record<string, string | number | boolean> | undefined }[] = [];
    const r = await rig({
      logs,
      fake: {
        gate: new Promise<void>(resolve => {
          release = resolve;
        }),
      },
    });
    await r.run(400);
    r.speak(0, 'Being made.');
    r.speak(1, 'Waiting one.');
    r.speak(2, 'Waiting two.');
    await r.run(200);
    r.hush();
    const hushed = logs.filter(line => line.message === 'voice.stream.hush');
    expect(hushed).toHaveLength(1);
    expect(hushed[0]?.fields).toMatchObject({ cut: false, dropped: 2 });
    expect(JSON.stringify(hushed)).not.toContain('Waiting');
    release?.();
    await r.run(1_000);
  });

  test('lines failed because the voice is gone are logged one by one with their code', async () => {
    const logs: { message: string; fields?: Record<string, string | number | boolean> | undefined }[] = [];
    const r = await rig({ fake: { warmHangs: true }, logs });
    r.speak(0, 'Waiting for the voice.');
    await r.run(20_500);
    const logged = logs.filter(line => line.message === 'voice.stream.line_refused');
    expect(logged.map(line => [line.fields?.line, line.fields?.code])).toEqual([[0, 'reply_voice_slow']]);
  });

  test('a hush while a line is being made throws that line away when it is done, and the lines queued behind it are never made', async () => {
    let release: (() => void) | undefined;
    const r = await rig({
      fake: {
        gate: new Promise<void>(resolve => {
          release = resolve;
        }),
      },
    });
    await r.run(400);
    r.speak(0, 'Hello there.');
    r.speak(1, 'Queued behind it.');
    await r.run(200);
    r.hush();
    release?.();
    await r.run(1_000);
    expect(r.fake.spoken).toEqual(['Hello there.']);
    expect(r.audio()).toHaveLength(0);
    expect(r.units().some(unit => unit.snapshot.audio?.failed !== undefined)).toBe(false);
  });

  test('V4: a drop takes back a line that is still waiting, and only that one; the lines around it are spoken in order', async () => {
    const r = await rig();
    await r.run(400);
    r.speak(0, 'A long first line to speak.');
    r.speak(1, 'Stale progress.');
    r.speak(2, 'The newest one.');
    await r.run(600);
    expect(r.audio().length).toBeGreaterThan(0);
    r.drop(1);
    await r.run(8_000);
    const spoken = r.audio().map(unit => unit.snapshot.audio?.id);
    expect(spoken).toContain(0);
    expect(spoken).toContain(2);
    expect(spoken).not.toContain(1);
    expect(spoken.indexOf(0)).toBeLessThan(spoken.indexOf(2));
    expect(r.audio().some(unit => unit.snapshot.audio?.id === 2 && unit.snapshot.audio.last)).toBe(true);
    // A dropped line is no failure: the device is not told to read it, it asked for it to go.
    expect(r.units().some(unit => unit.snapshot.audio?.failed !== undefined)).toBe(false);
    expect(r.closes).toEqual([]);
  });

  test('V4: a drop that comes after sound has gone down still takes the line back: the device never heard it and discards what is on the way', async () => {
    const r = await rig();
    await r.run(400);
    r.speak(0, 'A long first line to speak.');
    await r.run(600);
    expect(r.audio().some(unit => unit.snapshot.audio?.id === 0)).toBe(true);
    r.drop(0);
    await r.run(5_000);
    expect(r.audio().some(unit => unit.snapshot.audio?.id === 0 && unit.snapshot.audio.last)).toBe(false);
  });

  test('V4: a drop while the line is being made throws it away when it is done', async () => {
    let release: (() => void) | undefined;
    const r = await rig({
      fake: {
        gate: new Promise<void>(resolve => {
          release = resolve;
        }),
      },
    });
    await r.run(400);
    r.speak(0, 'Hello there.');
    await r.run(200);
    r.drop(0);
    release?.();
    await r.run(1_000);
    expect(r.audio()).toHaveLength(0);
    r.speak(1, 'Next one.');
    await r.run(2_000);
    expect(r.audio().some(unit => unit.snapshot.audio?.id === 1 && unit.snapshot.audio.last)).toBe(true);
  });

  test('a hush on a stream that did not ask for the reply voice is a protocol error', async () => {
    const r = await rig({ start: { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' } });
    r.hush();
    expect(r.closes).toEqual([STREAM_CLOSES.protocol]);
  });

  test('a frame of the wrong size, or not a speak frame, ends the stream as a protocol error', async () => {
    const wrong = await rig();
    wrong.stream.fromClient('{"t":"speak","id":0,"text":"hi"}');
    expect(wrong.closes).toEqual([STREAM_CLOSES.protocol]);
    const other = await rig();
    other.stream.fromClient(
      JSON.stringify({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' }).padEnd(1_024),
    );
    expect(other.closes).toEqual([STREAM_CLOSES.protocol]);
  });

  test('a line spoken for a ferret chat travels the same way, and a refused chat still says why', async () => {
    const r = await rig({
      start: {
        t: 'start',
        v: 2,
        codec: 'opus',
        class: 'clean',
        purpose: 'chat',
        ferretId: 'fer-1',
        session: SESSION,
        reply: 'machine',
      },
    });
    await r.run(400);
    // This rig has no send service, so a chat is refused: the refusal rides the larger unit like everything else.
    const last = r.units().at(-1)?.snapshot;
    expect(last?.error?.code).toBe('voice_unavailable');
    expect(r.frames.every(frame => frame.byteLength === UNIT)).toBe(true);
  });
});

describe('V-2: the reply audio is Opus, sized to the unit', () => {
  test('a line of 4,800 samples is eight packets: five in one unit, three in the next, the last one part sound', async () => {
    const r = await rig();
    await r.run(400);
    r.speak(0, 'Hi.'); // 3 characters = 0.3 s = 4,800 samples = 7.5 frames
    await r.run(1_000);
    const audio = r.audio();
    expect(audio.map(unit => unit.packets.length)).toEqual([5, 3]);
    expect(audio.map(unit => unit.samples)).toEqual([3_200, 1_600]);
    expect(audio.map(unit => unit.snapshot.audio?.last)).toEqual([false, true]);
    // Every packet is the class's constant size, so the audio area never changes the unit's size.
    for (const unit of audio) for (const packet of unit.packets) expect(packet.length).toBe(160);
    expect(r.frames.every(frame => frame.byteLength === UNIT)).toBe(true);
  });

  test('sound short of a whole frame at the end of a piece joins the next piece, so no gap and no part frame mid-line', async () => {
    const r = await rig();
    await r.run(400);
    r.speak(0, 'Hello there. And then some more words follow here.');
    await r.run(6_000);
    const audio = r.audio().filter(unit => unit.snapshot.audio?.id === 0);
    const total = audio.reduce((sum, unit) => sum + unit.samples, 0);
    expect(r.fake.spoken.length).toBeGreaterThan(1);
    expect(total).toBe(r.fake.spoken.reduce((sum, text) => sum + text.length * 1_600, 0));
    for (const unit of audio.slice(0, -1)) expect(unit.samples % 640).toBe(0);
    expect(audio.at(-1)?.snapshot.audio?.last).toBe(true);
  });

  test('a stream in class A makes 80-byte packets and 912-byte units', async () => {
    const r = await rig({ start: { t: 'start', v: 2, codec: 'opus', class: 'a', purpose: 'test', reply: 'machine' } });
    expect(r.codecs.opened.map(each => each.linkClass)).toEqual(['a']);
    expect(r.frames[0]?.byteLength).toBe(downlinkUnitBytesOf('a'));
  });

  test('while the socket holds more than 2 s of units no new line is made; the line already made is never dropped; it resumes when the socket drains', async () => {
    const r = await rig();
    await r.run(400);
    r.speak(0, 'First.');
    await r.run(200);
    expect(r.fake.spoken).toEqual(['First.']);
    r.backlog.bytes = 10 * UNIT + 1;
    r.speak(1, 'Second.');
    await r.run(1_000);
    expect(r.fake.spoken).toEqual(['First.']);
    // The first line still plays out whole.
    expect(r.audio().some(unit => unit.snapshot.audio?.id === 0 && unit.snapshot.audio.last)).toBe(true);
    r.backlog.bytes = 0;
    await r.run(1_200);
    expect(r.fake.spoken).toEqual(['First.', 'Second.']);
    expect(r.audio().some(unit => unit.snapshot.audio?.id === 1 && unit.snapshot.audio.last)).toBe(true);
  });

  test('a hush while synthesis waits for the socket drops what was waiting, and nothing is made after it', async () => {
    const r = await rig();
    await r.run(400);
    r.backlog.bytes = 10 * UNIT + 1;
    r.speak(0, 'Never said.');
    await r.run(400);
    r.hush();
    r.backlog.bytes = 0;
    await r.run(600);
    expect(r.fake.spoken).toEqual([]);
  });

  test('an encode that fails makes that line fail (the device reads it) and the stream goes on', async () => {
    const r = await rig();
    await r.run(400);
    r.codecs.failEncodes();
    r.speak(0, 'Hello.');
    await r.run(600);
    expect(r.audio().find(unit => unit.snapshot.audio?.id === 0)?.snapshot.audio?.failed).toBe('reply_voice_failed');
    expect(r.closes).toEqual([]);
  });

  test('a voice that never finishes loading is given up on at 20 s: absent, the queued line failed as slow, and the log says so', async () => {
    const logs: { message: string; fields?: Record<string, string | number | boolean> | undefined }[] = [];
    const r = await rig({ fake: { warmHangs: true }, logs });
    r.speak(0, 'First.');
    await r.run(19_000);
    expect(r.units().at(-1)?.snapshot.reply).toBe('loading');
    await r.run(2_000);
    expect(r.units().at(-1)?.snapshot.reply).toBe('absent');
    expect(r.audio().map(unit => unit.snapshot.audio)).toEqual([
      { id: 0, samples: 0, last: true, failed: 'reply_voice_slow' },
    ]);
    const warm = logs.find(line => line.message === 'voice.reply.warm');
    expect(warm?.fields).toMatchObject({ stream: 's1', outcome: 'timeout', code: 'reply_voice_slow' });
    // 2026-12-25 (replaces "the next line goes straight to the device"): a line that comes while the voice is absent for being slow
    // waits for the load that is still running, with a deadline of its own, and goes to the device only when that passes too.
    r.speak(1, 'Second.');
    await r.run(400);
    expect(r.units().at(-1)?.snapshot.reply).toBe('loading');
    await r.run(20_000);
    expect(r.units().at(-1)?.snapshot.reply).toBe('absent');
    expect(r.audio().at(-1)?.snapshot.audio).toMatchObject({ id: 1, failed: 'reply_voice_slow' });
  });

  test('a voice still ending from before is waited for on its own clock: 23 s of it do not cost the load its 20', async () => {
    const freed = Promise.withResolvers<void>();
    const r = await rig({ fake: { freed: freed.promise } });
    r.speak(0, 'First.');
    await r.run(19_000);
    expect(r.audio()).toEqual([]);
    await r.run(4_000);
    // The line that waited 20 s goes to the device, as ever; the voice itself is not given up.
    expect(r.audio().map(unit => unit.snapshot.audio)).toEqual([
      { id: 0, samples: 0, last: true, failed: 'reply_voice_slow' },
    ]);
    expect(r.units().at(-1)?.snapshot.reply).toBe('loading');
    freed.resolve();
    await r.run(400);
    expect(r.units().at(-1)?.snapshot.reply).toBe('ready');
    r.speak(1, 'Second.');
    await r.run(400);
    expect(r.fake.spoken).toEqual(['Second.']);
  });

  test('a line waits 20 s at most, however the seconds fall between the old voice and the new one', async () => {
    const freed = Promise.withResolvers<void>();
    const r = await rig({ fake: { freed: freed.promise, warmHangs: true } });
    r.speak(0, 'First.');
    await r.run(10_000);
    r.speak(1, 'Second.');
    freed.resolve();
    await r.run(9_000);
    expect(r.audio()).toEqual([]);
    await r.run(2_000); // 21 s: the first line's time is up, the load goes on
    expect(r.audio().map(unit => unit.snapshot.audio)).toEqual([
      { id: 0, samples: 0, last: true, failed: 'reply_voice_slow' },
    ]);
    expect(r.units().at(-1)?.snapshot.reply).toBe('loading');
    await r.run(10_000); // 31 s: the load had its own 20 s
    expect(r.audio().map(unit => unit.snapshot.audio?.id)).toEqual([0, 1]);
    expect(r.units().at(-1)?.snapshot.reply).toBe('absent');
  });

  test('a line whose time was up is never spoken as well when the voice comes later, and a younger one is', async () => {
    const freed = Promise.withResolvers<void>();
    const loaded = Promise.withResolvers<void>();
    const r = await rig({ fake: { freed: freed.promise, warmGate: loaded.promise } });
    r.speak(0, 'First.');
    await r.run(19_000);
    freed.resolve();
    r.speak(1, 'Second.');
    await r.run(2_000);
    expect(r.audio().map(unit => unit.snapshot.audio?.failed)).toEqual(['reply_voice_slow']);
    loaded.resolve();
    await r.run(400);
    expect(r.fake.spoken).toEqual(['Second.']);
    await r.run(25_000); // no clock of the loading time strikes later
    expect(r.units().at(-1)?.snapshot.reply).toBe('ready');
    expect(r.audio().filter(unit => unit.snapshot.audio?.failed !== undefined)).toHaveLength(1);
  });

  test('a call that ends while a voice is still ending loads none for nobody, and no clock of it strikes later', async () => {
    const logs: { message: string; fields?: Record<string, string | number | boolean> | undefined }[] = [];
    const freed = Promise.withResolvers<void>();
    const r = await rig({ fake: { freed: freed.promise }, logs });
    r.speak(0, 'First.');
    await r.run(400);
    expect(r.fake.warmed).toBeUndefined();
    r.stream.close();
    await r.run(26_000);
    freed.resolve();
    await r.run(400);
    expect(r.fake.warmed).toBeUndefined();
    expect(logs.map(line => line.message)).not.toContain('voice.reply.warm');
    expect(logs.map(line => line.message)).not.toContain('voice.stream.line_refused');
  });

  test('one that never ends is given up on at 25 s, and a load after it still at 20 s', async () => {
    const r = await rig({ fake: { freed: new Promise<void>(() => undefined) } });
    await r.run(24_000);
    expect(r.units().at(-1)?.snapshot.reply).toBe('loading');
    await r.run(2_000);
    expect(r.units().at(-1)?.snapshot.reply).toBe('absent');
    const freed = Promise.withResolvers<void>();
    const slow = await rig({ fake: { freed: freed.promise, warmHangs: true } });
    await slow.run(10_000);
    freed.resolve();
    await slow.run(19_000);
    expect(slow.units().at(-1)?.snapshot.reply).toBe('loading');
    await slow.run(2_000);
    expect(slow.units().at(-1)?.snapshot.reply).toBe('absent');
  });

  test('a voice that fails to load logs why (it used to be silent)', async () => {
    const logs: { message: string; fields?: Record<string, string | number | boolean> | undefined }[] = [];
    const r = await rig({ fake: { warmFails: true }, logs });
    await r.run(400);
    const warm = logs.find(line => line.message === 'voice.reply.warm');
    expect(warm?.fields).toMatchObject({ stream: 's1', outcome: 'absent', code: 'no_memory' });
    expect(typeof warm?.fields?.ms).toBe('number');
  });

  test('a voice that loads logs how long it took, and a stream end logs its code and how long it ran', async () => {
    const logs: { message: string; fields?: Record<string, string | number | boolean> | undefined }[] = [];
    const r = await rig({ logs });
    await r.run(400);
    expect(logs.find(line => line.message === 'voice.reply.warm')?.fields).toMatchObject({ outcome: 'ready' });
    r.speak(0, 'Hi.');
    await r.run(1_500);
    r.stream.close({ code: 1000, reason: 'bye' });
    const end = logs.find(line => line.message === 'voice.stream.end');
    expect(end?.fields).toMatchObject({ stream: 's1', purpose: 'test', code: 1000, linesSpoken: 1 });
    expect(Number(end?.fields?.ms)).toBeGreaterThan(1_000);
    expect(Number(end?.fields?.unitsIn)).toBeGreaterThan(10);
  });

  test('a stream the machine ends itself logs the close it sent', async () => {
    const logs: { message: string; fields?: Record<string, string | number | boolean> | undefined }[] = [];
    const r = await rig({ logs, start: { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' } });
    r.speak(0, 'Hello.');
    expect(logs.find(line => line.message === 'voice.stream.end')?.fields).toMatchObject({
      code: STREAM_CLOSES.protocol.code,
    });
  });
});

describe('the voice stream: word timings in the line caption', () => {
  test('a line that ends part way through a unit hands the rest to the next line, and that line’s caption rides the unit that holds its first sound: one caption per unit, none lost', async () => {
    const r = await rig();
    await r.run(400);
    // 9 characters = 14,400 samples: the last unit of line 0 has room, so line 1's first sound rides it as `next`.
    r.speak(0, 'Hi there.');
    r.speak(1, 'And another.');
    await r.run(3_000);
    const units = r.units();
    const ends = units.find(unit => unit.snapshot.audio?.last === true);
    expect(ends?.snapshot.audio?.next).toMatchObject({ id: 1 });
    // Line 0's caption rode its own first unit, so line 1's rides the unit that joined its first sound to line 0's end.
    expect(ends?.snapshot.line?.id).toBe(1);
    const captions = units.flatMap(unit => (unit.snapshot.line === undefined ? [] : [unit.snapshot.line]));
    expect(captions.map(caption => caption.id)).toEqual([0, 1]);
    for (const unit of units)
      expect([unit.snapshot.line].filter(line => line !== undefined).length).toBeLessThanOrEqual(1);
  });

  test('the first unit of a line carries its caption with the start of each word, in milliseconds from the first sound of the line', async () => {
    const r = await rig();
    await r.run(400);
    // 0.1 s of sound per character: 22 characters is 2.2 s, shared out by letters (+1 each): 6, 6, 3, 7 of 22.
    r.speak(0, 'Hello there my friend.');
    await r.run(3_000);
    const captions = r.units().flatMap(unit => (unit.snapshot.line === undefined ? [] : [unit.snapshot.line]));
    expect(captions).toHaveLength(1);
    expect(captions[0]).toMatchObject({ id: 0, offset: 0, total: 22, text: 'Hello there my friend.' });
    expect(captions[0]?.wordsMs).toEqual([0, 600, 1_200, 1_500]);
    // It rode the unit that holds the first sound of the line, not a later one.
    const first = r.units().find(unit => unit.snapshot.audio !== undefined);
    expect(first?.snapshot.line?.id).toBe(0);
  });

  test('a line of two pieces sends a caption per piece, the second timed from the start of the line and placed after the first', async () => {
    const r = await rig();
    await r.run(400);
    r.speak(0, 'I found the bug, and it was a missing await in the loader.');
    await r.run(8_000);
    const captions = r.units().flatMap(unit => (unit.snapshot.line === undefined ? [] : [unit.snapshot.line]));
    expect(captions.length).toBeGreaterThan(1);
    expect(captions[0]?.offset).toBe(0);
    const second = captions[1];
    expect(second?.offset).toBe((captions[0]?.text.length ?? 0) + 1);
    // The second piece starts where the sound of the first one ended.
    expect(second?.wordsMs?.[0]).toBeGreaterThanOrEqual((captions[0]?.text.length ?? 0) * 100 - 100);
  });

  test('a piece longer than one caption holds is cut so that every word reaches the phone with its sound (review 3378, 4)', async () => {
    const r = await rig();
    await r.run(400);
    // Twelve long words: one piece by its word count, 287 characters, over the caption's 256.
    const line = `${Array.from({ length: 12 }, (_, at) => `counterrevolutionary${String.fromCharCode(97 + at)}`).join(' ')}.`;
    r.speak(0, line);
    await r.run(40_000);
    const captions = r.units().flatMap(unit => (unit.snapshot.line === undefined ? [] : [unit.snapshot.line]));
    expect(captions.map(caption => caption.text).join(' ')).toBe(line);
    for (const caption of captions) expect(caption.wordsMs?.length).toBeGreaterThan(0);
  });

  test('a stream with no reply voice sends no caption', async () => {
    const r = await rig({ start: { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' } });
    await r.run(400);
    expect(r.units().every(unit => unit.snapshot.line === undefined)).toBe(true);
  });
});

describe('the voice stream: a piece too short for a whole frame', () => {
  test('its caption waits and goes down joined with the next piece, offsets and word starts kept', async () => {
    // The first piece (up to the comma) makes 100 samples, short of one 640-sample frame: it has no packet to ride.
    const r = await rig({
      fake: { soundOf: text => (text.includes('bug') ? new Float32Array(100).fill(0.5) : sound(text)) },
    });
    await r.run(400);
    r.speak(0, 'I found the bug, and it was a missing await in the loader.');
    await r.run(8_000);
    const captions = r.units().flatMap(unit => (unit.snapshot.line === undefined ? [] : [unit.snapshot.line]));
    expect(captions).toHaveLength(1);
    expect(captions[0]?.offset).toBe(0);
    expect(captions[0]?.text).toContain('bug');
    expect(captions[0]?.text).toContain('loader');
    expect(captions[0]?.wordsMs?.length).toBeGreaterThan(8);
  });
});
