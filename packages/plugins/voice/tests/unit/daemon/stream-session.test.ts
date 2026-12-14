import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import {
  STREAM_CLOSES,
  type StreamSnapshot,
  StreamSnapshotSchema,
  WordsAssembler,
  KeptAssembler,
  decodeDownlinkUnit,
  encodeUplinkUnit,
  downlinkUnitBytesOf,
  type StreamControl,
  type VoiceSpan,
} from '../../../contract/index.ts';
import { VoiceEngineError } from '../../../contract/index.ts';
import { formatSpokenTurn } from '@ferretry/plugin-conversation/contract';
import { turnsOver } from '../../support/daemon/turns.ts';
import { TurnUnavailable } from '../../../daemon/lib/google/turns.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import { FRESH_CUT, FRESH_ECHO, FRESH_PERSON, R3_CUT, R3_ECHO, R3_PERSON } from '../../support/echo-pairs.ts';
import { spansFromProbabilities, VAD_CHUNK } from '../../../daemon/lib/engine/spans.ts';
import { StreamRegistry } from '../../../daemon/lib/stream/registry.ts';
import { CaptureClock } from '../../../daemon/lib/stream/capture.ts';
import { SampleBuffer } from '../../../daemon/lib/stream/samples.ts';
import { VoiceStream, type StreamParts } from '../../../daemon/lib/stream/session.ts';
import { fakeCodecs, uplink } from '../../support/daemon/stream-codec.ts';
import { encodeHushFrame, encodeSpeakFrame } from '../../../contract/index.ts';

const snapshotOf = (frame: Uint8Array): StreamSnapshot => decodeDownlinkUnit('clean', frame).snapshot;

/** A voice is any audio louder than this; the fake VAD runs the REAL span rules over per-chunk loudness. */
const LOUD = 6_000;
const WORDS = ['please', 'check', 'the', 'build', 'and', 'tell', 'me', 'what', 'failed', 'today'];

/** Silero's job, done by loudness: the same hysteresis and minimum lengths decide what a span is. */
const fakeSpans = (samples: Float32Array): readonly VoiceSpan[] => {
  const probabilities: number[] = [];
  for (let at = 0; at + VAD_CHUNK <= samples.length; at += VAD_CHUNK) {
    let peak = 0;
    for (let index = at; index < at + VAD_CHUNK; index += 1) peak = Math.max(peak, Math.abs(samples[index] ?? 0));
    probabilities.push(peak * 32768 >= LOUD ? 0.9 : 0.05);
  }
  return spansFromProbabilities(probabilities, samples.length);
};

interface Rig {
  readonly clock: ReturnType<typeof fixedClock>;
  readonly frames: Uint8Array[];
  readonly closes: { code: number; reason: string }[];
  readonly sent: { ferretId: string; message: string; sendId: string }[];
  /** The ferret ids a send was audited for. */
  readonly audited: string[];
  readonly transcribed: number[];
  readonly registry: StreamRegistry;
  readonly stream: VoiceStream;
  snapshot(): StreamSnapshot;
  /** Every snapshot sent so far, oldest first. */
  snapshots(): StreamSnapshot[];
  /** The phone: one 40 ms unit per call, echoing the newest nonce it has seen unless it is `dead`. */
  /** `heard`: the units are marked captured while the device's reply was heard (a device on the audio timeline). */
  talk(
    ms: number,
    options?: { loud?: boolean; control?: StreamControl; dead?: boolean; heard?: boolean },
  ): Promise<void>;
  start(record: object): void;
  ended: number;
}

const said = (text: string) => ({ text, decodeMs: 1, realTimeFactor: 0 });

const settle = async (): Promise<void> => {
  for (let round = 0; round < 6; round += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

async function rig(
  overrides: {
    send?: StreamParts['send'];
    /** `transcribe` is a decode of the whole take: the turn is built over it (an engine that cannot stream), or `openTurn` is given. */
    engine?: Partial<StreamParts['engine']> & {
      transcribe?: (samples: Float32Array) => Promise<{ text: string; decodeMs: number; realTimeFactor: number }>;
    };
    claimFerret?: StreamParts['claimFerret'];
    mayChat?: StreamParts['mayChat'];
    resolveFerret?: StreamParts['resolveFerret'];
    registry?: StreamRegistry;
    streamId?: string;
    buffered?: number;
    codecs?: ReturnType<typeof fakeCodecs>;
    /** The machine's reply voice, for a stream that asks for it. */
    reply?: StreamParts['reply'];
    /** The stream's log, to read what it says (counts only). */
    log?: StreamParts['log'];
  } = {},
): Promise<Rig> {
  const clock = fixedClock();
  const frames: Uint8Array[] = [];
  const closes: { code: number; reason: string }[] = [];
  const sent: Rig['sent'] = [];
  const audited: string[] = [];
  const transcribed: number[] = [];
  let counter = 0;
  const downstream: SocketDownstream = {
    send(frame) {
      frames.push(frame as Uint8Array);
      return (frame as Uint8Array).byteLength;
    },
    close(code, reason) {
      closes.push({ code, reason });
    },
    bufferedBytes: () => overrides.buffered ?? 0,
  };
  const registry = overrides.registry ?? new StreamRegistry();
  let ended = 0;
  const decode =
    overrides.engine?.transcribe ??
    (async (samples: Float32Array) => {
      transcribed.push(samples.length);
      const seconds = samples.length / 16_000;
      return {
        text: WORDS.slice(0, Math.max(1, Math.min(WORDS.length, Math.floor(seconds * 2)))).join(' '),
        decodeMs: 10,
        realTimeFactor: 0.1,
      };
    });
  const codecs = overrides.codecs ?? fakeCodecs();
  const stream = new VoiceStream({
    codecs,
    engine: {
      detectSpeech: overrides.engine?.detectSpeech ?? (async samples => fakeSpans(samples)),
      openTurn: overrides.engine?.openTurn ?? turnsOver(decode),
    },
    ...(overrides.reply === undefined ? {} : { reply: overrides.reply }),
    clock,
    downstream,
    streamId: overrides.streamId ?? 'abc123',
    nonce: () => `${(counter++).toString(16).padStart(16, '0')}`.replace(/^0{16}$/u, '0000000000000001'),
    send:
      'send' in overrides
        ? overrides.send
        : async (ferretId, message, sendId) => {
            sent.push({ ferretId, message, sendId });
            return { ok: true };
          },
    mayChat: overrides.mayChat ?? (() => true),
    resolveFerret: overrides.resolveFerret ?? (async reference => reference),
    recordSent: ferretId => void audited.push(ferretId),
    claimFerret: overrides.claimFerret ?? (ferret => registry.claimFerret(ferret)),
    kept: {
      keep: (ferretId, kept) => registry.kept.keep('device:d1', ferretId, kept, clock.nowMs()),
      peek: ferretId => registry.kept.peek('device:d1', ferretId, clock.nowMs()),
    },
    announced: {
      has: (ferret, session) => registry.announcedTo(ferret, session, clock.nowMs()),
      mark: (ferret, session) => registry.markAnnounced(ferret, session, clock.nowMs()),
    },
    onEnd: () => {
      ended += 1;
    },
    log: overrides.log ?? { info: () => undefined },
  });
  await stream.open();
  const snapshots = (): StreamSnapshot[] => frames.map(snapshotOf);
  let echo: string | undefined;
  const view: Rig = {
    clock,
    frames,
    closes,
    sent,
    audited,
    transcribed,
    registry,
    stream,
    snapshot: () => snapshots().at(-1) as StreamSnapshot,
    snapshots,
    start: record => stream.fromClient(JSON.stringify(record)),
    async talk(ms, options = {}) {
      for (let at = 0; at < ms; at += 40) {
        await clock.advance(40);
        const latest = frames.at(-1);
        if (latest !== undefined && options.dead !== true) echo = snapshotOf(latest).nonce;
        stream.fromClient(
          uplink('clean', {
            loud: options.loud === true,
            control: options.control ?? 'none',
            echo,
            heard: options.heard,
          }),
        );
        if (at % 200 === 160) await settle();
      }
      await settle();
    },
    get ended() {
      return ended;
    },
  };
  return view;
}

const chat = {
  t: 'start',
  v: 2,
  codec: 'opus',
  class: 'clean',
  purpose: 'chat',
  ferretId: 'fer-1',
  session: 'vm-test-session',
} as const;
const test_ = { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' } as const;

describe('the voice stream: what the machine hears and shows', () => {
  test('Talk to test: live words appear while you speak, the final words follow the pause, and nothing is sent', async () => {
    const r = await rig();
    r.start(test_);
    await r.talk(2_000); // lead-in silence, and the models load
    expect(r.snapshot().state).toBe('listening');
    await r.talk(3_000, { loud: true });
    const interim = r.snapshots().filter(snapshot => snapshot.words !== undefined && !snapshot.words.final);
    expect(interim.length).toBeGreaterThan(0);
    expect(r.snapshot().state).toBe('hearing');
    await r.talk(2_500); // past the 1.5 s pause
    const final = r.snapshots().filter(snapshot => snapshot.words?.final === true);
    expect(final.length).toBeGreaterThan(0);
    expect(r.snapshot().last).toMatchObject({ turn: 1, outcome: 'heard' });
    expect(r.sent).toEqual([]);
    expect(r.snapshot().state).toBe('listening');
  });

  test('a pause shorter than the style is not the end of the turn', async () => {
    const r = await rig();
    r.start(test_);
    await r.talk(1_500);
    await r.talk(1_000, { loud: true });
    await r.talk(800); // under 1.5 s
    await r.talk(1_000, { loud: true });
    expect(r.snapshot().turn).toBe(1);
    expect(r.snapshot().last).toBeUndefined();
    await r.talk(2_500);
    expect(r.snapshot().last).toMatchObject({ turn: 1, outcome: 'heard' });
  });

  test('silence alone makes no turn, and a muted phone is not listened to', async () => {
    const r = await rig();
    r.start(test_);
    await r.talk(4_000);
    expect(r.snapshot()).toMatchObject({ state: 'listening', turn: 0 });
    await r.talk(40, { control: 'muted' });
    await r.talk(3_000, { loud: true, control: 'muted' });
    expect(r.snapshot().state).toBe('muted');
    expect(r.snapshot().turn).toBe(0);
    await r.talk(240, { control: 'unmuted' });
    expect(r.snapshot().state).toBe('listening');
  });

  test('a long transcript arrives in fragments over several units and reassembles', async () => {
    const long = Array.from({ length: 400 }, (_, index) => `word${index} é 😀`).join(' ');
    const r = await rig({
      engine: { transcribe: async () => ({ text: long, decodeMs: 1, realTimeFactor: 0 }) },
    });
    r.start(test_);
    await r.talk(1_500);
    await r.talk(2_000, { loud: true });
    await r.talk(4_000);
    const assembler = new WordsAssembler();
    let whole: string | undefined;
    const finals = r.snapshots().filter(snapshot => snapshot.words?.final === true);
    expect(finals.length).toBeGreaterThan(3);
    for (const snapshot of finals) {
      const done = assembler.accept(snapshot.words as NonNullable<typeof snapshot.words>);
      if (done !== undefined) whole = done.text;
    }
    expect(whole).toBe(long);
    for (const frame of r.frames) expect(frame.byteLength).toBe(downlinkUnitBytesOf('clean'));
  });
});

describe('the voice stream: when it sends, and when it must not', () => {
  const speakThenPause = async (r: Rig, phone: { dead?: boolean } = {}): Promise<void> => {
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000, phone);
  };

  test('voice mode sends the finished turn once, at the pause, as "(voice) …" with a stable id', async () => {
    const r = await rig();
    r.start(chat);
    await speakThenPause(r);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toMatchObject({ ferretId: 'fer-1', sendId: 'abc123:1' });
    expect(r.sent[0]?.message).toStartWith('(voice mode on) (voice) please check');
    expect(r.snapshot().last).toEqual({ turn: 1, outcome: 'sent', sendId: 'abc123:1' });
    await r.talk(2_000);
    expect(r.sent).toHaveLength(1);
  });

  test('RED→GREEN: voice mode with no style sends a finished turn after 0.6 s of quiet, and not before (V6)', async () => {
    const r = await rig();
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(400); // under the 0.6 s the Quick style waits
    expect(r.sent).toHaveLength(0);
    await r.talk(1_000); // the 0.6 s plus the detector's margin and the phone's proof
    expect(r.sent).toHaveLength(1);
  });

  test('a finished take is sent at the pause, never held', async () => {
    const r = await rig({ engine: { transcribe: async () => said('please check the build') } });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_000, { loud: true });
    await r.talk(1_500);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toEndWith('please check the build');
  });

  test('V6: a style the start names still wins over the voice-mode default', async () => {
    const r = await rig();
    r.start({ ...chat, style: 'normal' });
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(800); // under the 1.0 s Normal waits
    expect(r.sent).toHaveLength(0);
    await r.talk(1_000);
    expect(r.sent).toHaveLength(1);
  });

  test('V6: Talk to test keeps Normal (1.0 s)', async () => {
    const r = await rig();
    r.start(test_);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(800);
    expect(r.snapshot().last).toBeUndefined();
    await r.talk(1_000);
    expect(r.snapshot().last).toMatchObject({ turn: 1, outcome: 'heard' });
  });

  test('a second turn is a second message with its own id', async () => {
    const r = await rig();
    r.start(chat);
    await speakThenPause(r);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.sent.map(item => item.sendId)).toEqual(['abc123:1', 'abc123:2']);
  });

  test('RED→GREEN: a phone that stopped answering at the pause cancels the turn and nothing is sent', async () => {
    const r = await rig();
    r.start(chat);
    // Units still arrive for a moment after a phone dies, and they carry the OLD nonce: only an echo of a nonce issued
    // after the pause proves the phone is alive.
    await speakThenPause(r, { dead: true });
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ turn: 1, outcome: 'cancelled', code: 'phone_silent' });
  });

  describe('V-5: kept words', () => {
    const gather = (r: Rig): string | undefined => {
      const assembler = new KeptAssembler();
      let whole: string | undefined;
      for (const snapshot of r.snapshots()) {
        if (snapshot.kept === undefined) continue;
        whole = assembler.accept(snapshot.kept)?.words ?? whole;
      }
      return whole;
    };

    test('a turn cancelled because the phone went silent is KEPT for this device and ferret, offered back, never auto-sent', async () => {
      const r = await rig();
      r.start(chat);
      await speakThenPause(r, { dead: true });
      expect(r.sent).toEqual([]);
      const entry = r.registry.kept.peek('device:d1', 'fer-1', r.clock.nowMs());
      expect(entry).toMatchObject({ turn: 1, streamId: 'abc123', state: 'kept' });
      await r.talk(1_000); // the phone is back: the next units offer the words
      expect(gather(r)).toBe(entry?.words as string);
      expect(r.sent).toEqual([]);
      for (const frame of r.frames) expect(frame.byteLength).toBe(downlinkUnitBytesOf('clean'));
    });

    test('the words are offered once per stream, not on every unit', async () => {
      const r = await rig();
      r.start(chat);
      await speakThenPause(r, { dead: true });
      await r.talk(3_000);
      const pieces = r.snapshots().filter(snapshot => snapshot.kept !== undefined);
      expect(pieces).toHaveLength(1);
    });

    test('a long kept turn arrives in fragments (4,000 bytes of two-byte letters) and reassembles', async () => {
      const long = 'é'.repeat(2_000);
      const r = await rig({ engine: { transcribe: async () => ({ text: long, decodeMs: 1, realTimeFactor: 0 }) } });
      r.start(chat);
      await speakThenPause(r, { dead: true });
      await r.talk(4_000);
      expect(r.snapshots().filter(snapshot => snapshot.kept !== undefined).length).toBeGreaterThan(2);
      expect(gather(r)).toBe(`(${long})`.slice(1, -1));
      for (const frame of r.frames) expect(frame.byteLength).toBe(downlinkUnitBytesOf('clean'));
    });

    test('over 4 KiB of UTF-8 BYTES is not kept at all (the review L1: bytes, not characters)', async () => {
      const r = await rig({
        engine: { transcribe: async () => ({ text: '漢'.repeat(1_400), decodeMs: 1, realTimeFactor: 0 }) },
      });
      r.start(chat);
      await speakThenPause(r, { dead: true });
      await r.talk(2_000);
      expect(r.registry.kept.peek('device:d1', 'fer-1', r.clock.nowMs())).toBeUndefined();
      expect(gather(r)).toBeUndefined();
      expect(r.snapshot().last).toMatchObject({ outcome: 'cancelled', code: 'phone_silent' });
    });

    test('a newer cancelled turn replaces the older one for the same ferret', async () => {
      const r = await rig();
      r.start(chat);
      await speakThenPause(r, { dead: true });
      await r.talk(2_500, { loud: true, dead: true });
      await r.talk(3_000, { dead: true });
      const entry = r.registry.kept.peek('device:d1', 'fer-1', r.clock.nowMs());
      expect(entry?.turn).toBe(2);
    });

    test('M2: reopen after a kept turn, speak 2 turns: both arrive once under the NEW stream’s ids, the kept entry stays offered and unsent', async () => {
      const registry = new StreamRegistry();
      const first = await rig({ registry });
      first.start(chat);
      await speakThenPause(first, { dead: true });
      expect(first.sent).toEqual([]);
      first.stream.close();
      const second = await rig({ registry, streamId: 'xyz789' });
      second.start(chat);
      await speakThenPause(second);
      await second.talk(2_500, { loud: true });
      await second.talk(3_000);
      expect(second.sent.map(item => item.sendId)).toEqual(['xyz789:1', 'xyz789:2']);
      // The earlier stream's words are still kept (never auto-sent), offered by the new stream under their OWN stream id.
      expect(registry.kept.peek('device:d1', 'fer-1', second.clock.nowMs())).toMatchObject({
        streamId: 'abc123',
        turn: 1,
        state: 'kept',
      });
      expect(second.snapshots().find(snapshot => snapshot.kept !== undefined)?.kept).toMatchObject({
        streamId: 'abc123',
        turn: 1,
      });
    });

    test('a test stream keeps nothing, and a turn that was sent keeps nothing', async () => {
      const r = await rig();
      r.start(chat);
      await speakThenPause(r);
      expect(r.sent).toHaveLength(1);
      expect(r.registry.kept.peek('device:d1', 'fer-1', r.clock.nowMs())).toBeUndefined();
    });
  });

  test('a phone that goes quiet altogether is closed, and nothing is sent', async () => {
    const r = await rig();
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_000, { loud: true });
    await r.clock.advance(6_000);
    await settle();
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.silentPhone);
    expect(r.sent).toEqual([]);
    expect(r.ended).toBe(1);
  });

  test('a send the mailbox refused is reported, not repeated', async () => {
    let calls = 0;
    const r = await rig({
      send: async () => {
        calls += 1;
        return { ok: false, code: 'send_refused' };
      },
    });
    r.start(chat);
    await speakThenPause(r);
    expect(calls).toBe(1);
    expect(r.snapshot().last).toMatchObject({ turn: 1, outcome: 'failed', code: 'send_refused' });
  });

  test('an acknowledgement that never came (the send threw) is not retried by the stream', async () => {
    let calls = 0;
    const r = await rig({
      send: async () => {
        calls += 1;
        throw new Error('the socket closed under the send');
      },
    });
    r.start(chat);
    await speakThenPause(r);
    await r.talk(3_000);
    expect(calls).toBe(1);
    expect(r.snapshot().last).toMatchObject({ outcome: 'failed', code: 'send_refused' });
  });

  test('a turn with no words (noise the model could not read) sends nothing', async () => {
    const r = await rig({ engine: { transcribe: async () => ({ text: '  ', decodeMs: 1, realTimeFactor: 0 }) } });
    r.start(chat);
    await speakThenPause(r);
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'no_words' });
  });

  test('"End" from the phone closes the stream and releases the ferret for the next one', async () => {
    const registry = new StreamRegistry();
    const first = await rig({ registry });
    first.start(chat);
    await first.talk(400);
    const second = await rig({ registry });
    second.start(chat);
    await second.talk(200);
    expect(second.snapshot().error).toMatchObject({ code: 'voice_busy' });
    expect(second.closes.at(-1)).toEqual(STREAM_CLOSES.busy);
    await first.talk(40, { control: 'end' });
    expect(first.closes.at(-1)).toEqual(STREAM_CLOSES.ended);
    const third = await rig({ registry });
    third.start(chat);
    await third.talk(1_500);
    expect(third.snapshot().error).toBeUndefined();
  });

  test('RED→GREEN (before: End closed at once and threw away the audio queued ahead of it): End waits for every unit sent before it to be decoded and counted', async () => {
    const codecs = fakeCodecs();
    const r = await rig({ codecs });
    r.start(chat);
    await r.talk(400);
    const held = codecs.holdDecodes();
    await r.talk(400, { loud: true }); // ten units wait in the host
    await r.talk(40, { control: 'end' });
    expect(r.closes).toEqual([]); // the End is behind them
    held.release();
    await settle();
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.ended);
    expect(r.ended).toBe(1);
  });

  test('an End whose audio is all counted already closes at once, and units sent after it are never looked at', async () => {
    const codecs = fakeCodecs();
    const r = await rig({ codecs });
    r.start(chat);
    await r.talk(400);
    await r.talk(80, { control: 'end' }); // the End unit and a unit behind it arrive in one go
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.ended);
    expect(r.closes.filter(close => close.code === STREAM_CLOSES.ended.code)).toHaveLength(1);
  });

  test('with Conversation off, voice mode is refused out loud instead of listening to no purpose', async () => {
    const r = await rig({ send: undefined });
    r.start(chat);
    expect(r.snapshot().error).toMatchObject({ code: 'voice_unavailable' });
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.failed);
  });
});

describe('the voice stream: `scanned` says how much uplink audio the machine has looked at', () => {
  const units = (ms: number): number => Math.ceil(ms / 40);

  test('an empty pass counts, even over less than a quarter second of audio; it never passes the units sent', async () => {
    const r = await rig();
    r.start(chat);
    await r.talk(440);
    const seen = r.snapshots().map(each => each.scanned);
    // The first tick looks at four units (160 ms: under the quarter second a voice check needs) and finds nothing to open.
    expect(seen.some(count => count !== undefined && count > 0 && count < 6)).toBe(true);
    await r.talk(1_000);
    const last = r.snapshot().scanned ?? -1;
    expect(last).toBeGreaterThanOrEqual(units(440));
    expect(last).toBeLessThanOrEqual(units(440) + units(1_000));
    for (let index = 1; index < seen.length; index += 1)
      expect(seen[index] ?? 0).toBeGreaterThanOrEqual(seen[index - 1] ?? 0);
  });

  test('it does not move while a turn is open: the turn outcome is the acknowledgment, and the count catches up after it', async () => {
    const r = await rig();
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    const open = r.snapshots().filter(each => each.turn === 1 && each.last?.turn !== 1);
    expect(open.length).toBeGreaterThan(3);
    const first = open[0]?.scanned;
    expect(first).toBeDefined();
    // Every snapshot while the turn is open carries the same count: it never passes a unit the open turn holds.
    for (const each of open) expect(each.scanned).toBe(first);
    expect(first ?? 0).toBeLessThan(units(1_500) + units(2_500));
    await r.talk(3_000);
    expect(r.snapshot().last).toMatchObject({ turn: 1, outcome: 'sent' });
    const sent = units(1_500) + units(2_500) + units(3_000);
    await r.talk(600);
    expect(r.snapshot().scanned ?? -1).toBeGreaterThanOrEqual(sent);
    expect(r.snapshot().scanned ?? Number.MAX_SAFE_INTEGER).toBeLessThanOrEqual(sent + units(600));
  });

  test('a muted phone has nothing the machine has not seen: it counts every unit received', async () => {
    const r = await rig();
    r.start(chat);
    await r.talk(40, { control: 'muted' });
    await r.talk(1_000, { control: 'muted' });
    await r.talk(400, { control: 'muted' });
    expect(r.snapshot().scanned ?? -1).toBeGreaterThanOrEqual(units(40) + units(1_000));
  });
});

describe('the voice stream: an engine that cannot keep up fails out loud', () => {
  test('a FINAL decode that never answers fails the turn as engine_timeout, and the next turn starts clean', async () => {
    let hung = true; // every decode of the first turn (interim, early and final) hangs; only the final one can lose the turn
    const r = await rig({
      engine: {
        transcribe: async samples =>
          hung
            ? await new Promise(() => undefined)
            : { text: `again ${samples.length}`, decodeMs: 1, realTimeFactor: 0 },
      },
    });
    r.start(test_);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(15_000); // the interim decode hangs (skipped after its 5 s budget); the final one then hangs too and the turn is lost, out loud
    expect(r.snapshot().last).toMatchObject({ outcome: 'failed', code: 'engine_timeout' });
    hung = false;
    await r.talk(1_200);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'heard' });
  });

  test('three lost turns in a row end the stream and say the machine is overloaded', async () => {
    const r = await rig({
      engine: {
        transcribe: async () => {
          throw new VoiceEngineError('load_failed', 'x');
        },
      },
    });
    r.start(test_);
    for (let turn = 0; turn < 5 && r.closes.length === 0; turn += 1) {
      await r.talk(1_500);
      await r.talk(2_500, { loud: true });
      await r.talk(3_000);
    }
    expect(
      r
        .snapshots()
        .some(snapshot => snapshot.error?.code === 'engine_failed' || snapshot.error?.code === 'engine_overloaded'),
    ).toBe(true);
    expect(r.closes.length).toBe(1);
  });

  test('not enough memory to load speech is said as such, and ends the stream', async () => {
    const r = await rig({
      engine: {
        detectSpeech: async () => {
          throw new VoiceEngineError('no_memory', 'x');
        },
      },
    });
    r.start(test_);
    await settle();
    expect(r.snapshot().error).toMatchObject({ code: 'voice_no_memory' });
    expect(r.closes).toHaveLength(1);
  });

  test('a load that was superseded (the engine unloaded while this waited) is asked again once', async () => {
    let calls = 0;
    const r = await rig({
      engine: {
        detectSpeech: async samples => {
          calls += 1;
          if (calls === 1) throw new VoiceEngineError('not_ready', 'Speech was stopped while it was loading.');
          return fakeSpans(samples);
        },
      },
    });
    r.start(test_);
    await r.talk(1_000);
    expect(r.snapshot().state).toBe('listening');
    expect(r.closes).toEqual([]);
  });
});

describe('the voice stream: malformed is fatal', () => {
  test('audio before the start record, a bad start, and a second start each close with a protocol error', async () => {
    const before = await rig();
    before.stream.fromClient(uplink('clean'));
    expect(before.closes.at(-1)).toEqual(STREAM_CLOSES.protocol);

    const bad = await rig();
    bad.start({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'chat', session: 'vm-test-session' }); // no ferret
    expect(bad.closes.at(-1)).toEqual(STREAM_CLOSES.protocol);

    const twice = await rig();
    twice.start(test_);
    twice.start(test_);
    expect(twice.closes.at(-1)).toEqual(STREAM_CLOSES.protocol);
  });

  test('a unit with a control the stream does not define closes with a protocol error', async () => {
    const r = await rig();
    r.start(test_);
    const unit = uplink('clean');
    unit[160] = 9; // the control byte, right after the Opus area
    r.stream.fromClient(unit);
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.protocol);
  });

  test('audio that arrives much faster than real time is closed', async () => {
    const r = await rig();
    r.start(test_);
    const unit = uplink('clean');
    for (let index = 0; index < 400; index += 1) r.stream.fromClient(unit);
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.tooFast);
  });

  test('a stream that never says what it is for is closed after five seconds', async () => {
    const r = await rig();
    await r.clock.advance(5_400);
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.protocol);
  });

  test('units may arrive in any chunking: half a unit, then three', async () => {
    const r = await rig();
    r.start(test_);
    const unit = uplink('clean', { loud: true });
    const joined = new Uint8Array(unit.byteLength * 3);
    for (let index = 0; index < 3; index += 1) joined.set(unit, index * unit.byteLength);
    r.stream.fromClient(joined.slice(0, 700));
    r.stream.fromClient(joined.slice(700));
    expect(r.closes).toEqual([]);
  });
});

describe('the voice stream: edges', () => {
  test('a start record that is not JSON closes with a protocol error', async () => {
    const r = await rig();
    r.stream.fromClient('{nope');
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.protocol);
  });

  test('a unit may arrive as an ArrayBuffer as well as a view', async () => {
    const r = await rig();
    r.start(test_);
    const unit = uplink('clean', { loud: true });
    r.stream.fromClient(unit.buffer.slice(unit.byteOffset, unit.byteOffset + unit.byteLength) as ArrayBuffer);
    expect(r.closes).toEqual([]);
  });

  test("a failure that is not the wire's (a defect) is not hidden as a protocol error", async () => {
    const r = await rig({
      mayChat: () => {
        throw new Error('the grant check broke');
      },
    });
    expect(() => r.start(chat)).toThrow('the grant check broke');
    expect(r.closes).toEqual([]);
  });

  test('an engine failure of an unknown kind ends the stream as engine_failed', async () => {
    const r = await rig({
      engine: {
        transcribe: async () => {
          throw new Error('the worker died');
        },
      },
    });
    r.start(test_);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.snapshots().some(snapshot => snapshot.error?.code === 'engine_failed')).toBe(true);
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.failed);
  });

  test('a socket the browser stopped reading ends the stream instead of growing', async () => {
    const r = await rig({ buffered: 1_000_000 });
    r.start(test_);
    await r.clock.advance(400);
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.overloaded);
  });

  test('three turns lost to a hung engine in a row end the stream as engine_overloaded', async () => {
    const r = await rig({ engine: { transcribe: () => new Promise(() => undefined) } });
    r.start(test_);
    for (let turn = 0; turn < 3; turn += 1) {
      await r.talk(1_500);
      await r.talk(2_500, { loud: true });
      await r.talk(12_000);
    }
    expect(r.snapshots().some(snapshot => snapshot.error?.code === 'engine_overloaded')).toBe(true);
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.overloaded);
  });
});

describe('the sample buffer', () => {
  test('holds more than its first ten seconds, hands back slices, and forgets from the front', () => {
    const buffer = new SampleBuffer();
    for (let second = 0; second < 12; second += 1) buffer.append(new Int16Array(16_000).fill(16_384));
    expect(buffer.length).toBe(12 * 16_000);
    expect(buffer.slice(0, 2)[0]).toBe(0.5);
    expect(buffer.slice(5, 7)).toHaveLength(2);
    expect(buffer.dropBefore(16_000)).toBe(16_000);
    expect(buffer.length).toBe(11 * 16_000);
  });

  test("places every sample on the phone's capture clock, across a mute and after the front is forgotten", () => {
    const buffer = new SampleBuffer();
    const unit = new Int16Array(640);
    buffer.append(unit, 0);
    buffer.append(unit, 1);
    // Units 2 to 9 were muted: they never reached the buffer, so the next sound is unit 10 although it sits at offset 1280.
    buffer.append(unit, 10);
    buffer.append(unit, 11);
    expect(buffer.unitAt(0)).toBe(0);
    expect(buffer.unitAt(960)).toBe(1.5);
    expect(buffer.unitAt(1_280)).toBe(10);
    expect(buffer.unitAt(2_240)).toBe(11.5);
    buffer.dropBefore(960);
    expect(buffer.unitAt(0)).toBe(1.5);
    expect(buffer.unitAt(320)).toBe(10);
    expect(buffer.unitAt(640)).toBe(10.5);
  });
});

describe('the capture clock', () => {
  test('a unit held up on the way never moves when the phone captured the ones before or after it', () => {
    const clock = new CaptureClock();
    expect(clock.at(0)).toBeUndefined();
    // Unit 0 arrives at 1040 ms: its capture began no later than 1000 ms.
    expect(clock.arrive(1_040)).toBe(0);
    expect(clock.arrive(1_080)).toBe(1);
    // A 1.4 s stall: units 2 and 3 arrive late, together.
    expect(clock.arrive(2_520)).toBe(2);
    expect(clock.arrive(2_520)).toBe(3);
    expect(clock.at(0)).toBe(1_000);
    expect(clock.at(3)).toBe(1_120);
    // A unit that arrives sooner than any before tightens the bound: capture is placed by the least delay seen.
    // Unit 4 at 1150 ms: its capture ended no later than then, so the capture began no later than 950 ms.
    expect(clock.arrive(1_150)).toBe(4);
    expect(clock.at(0)).toBe(950);
  });
});

/** The final decode answers when the test says so: the moment between "the pause was heard" and "the words are known". */
const gatedFinal = () => {
  let hold = false;
  let release: () => void = () => undefined;
  return {
    hold: () => {
      hold = true;
    },
    release: () => {
      hold = false;
      release();
    },
    transcribe: async (samples: Float32Array) => {
      if (hold) await new Promise<void>(resolve => (release = resolve));
      return { text: samples.length > 0 ? 'please check the build' : '', decodeMs: 1, realTimeFactor: 0 };
    },
  };
};

const turn = async (r: Rig): Promise<void> => {
  await r.talk(1_500);
  await r.talk(2_500, { loud: true });
  await r.talk(3_000);
};

describe('the voice stream: voice chat needs the fleet permission as well (review 2481, blocking 1)', () => {
  test('RED→GREEN: a chat start without fleet.use is refused in a plain sentence, and nothing is sent or audited', async () => {
    const r = await rig({ mayChat: () => false });
    r.start(chat);
    expect(r.snapshot().error).toMatchObject({ code: 'fleet_not_granted' });
    expect(r.snapshot().error?.message).toContain('fleet');
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.forbidden);
    await turn(r);
    expect(r.sent).toEqual([]);
    expect(r.audited).toEqual([]);
  });

  test('Talk to test needs only voice.use: it still works without fleet.use', async () => {
    const r = await rig({ mayChat: () => false });
    r.start(test_);
    await turn(r);
    expect(r.snapshot().last).toMatchObject({ turn: 1, outcome: 'heard' });
    expect(r.closes).toEqual([]);
  });

  test('RED→GREEN: a grant narrowed mid-stream refuses the NEXT turn; the one before it was sent and audited once', async () => {
    let granted = true;
    const r = await rig({ mayChat: () => granted });
    r.start(chat);
    await turn(r);
    expect(r.sent).toHaveLength(1);
    expect(r.audited).toEqual(['fer-1']);
    granted = false;
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.sent).toHaveLength(1);
    expect(r.audited).toEqual(['fer-1']);
    expect(r.snapshot().error).toMatchObject({ code: 'fleet_not_granted' });
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.forbidden);
  });

  test('an unanswerable fleet grant on a generation closes the chat and later notices do nothing', async () => {
    let broken = false;
    const r = await rig({
      mayChat: () => {
        if (broken) throw new Error('synthetic grant lookup failure');
        return true;
      },
    });
    r.start(chat);
    await r.talk(400);
    broken = true;
    r.stream.grantsChanged();
    expect(r.snapshot().error).toMatchObject({ code: 'fleet_not_granted' });
    expect(r.closes).toEqual([STREAM_CLOSES.forbidden]);
    r.stream.grantsChanged();
    expect(r.closes).toHaveLength(1);
  });

  test('a send the mailbox refused leaves no audit record', async () => {
    const r = await rig({ send: async () => ({ ok: false, code: 'send_refused' }) });
    r.start(chat);
    await turn(r);
    expect(r.audited).toEqual([]);
  });
});

describe('the voice stream: a phone that is gone, or an End, during the final decode must not send (review 2481, c)', () => {
  test('RED→GREEN: End pressed while the final words are being decoded sends nothing', async () => {
    const gate = gatedFinal();
    const r = await rig({ engine: { transcribe: gate.transcribe } });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    gate.hold();
    await r.talk(2_000); // the pause is heard; the final decode now waits
    await r.talk(1_000); // the phone still answers every unit while it waits
    await r.talk(40, { control: 'end' });
    gate.release();
    await settle();
    await r.talk(40);
    expect(r.sent).toEqual([]);
    expect(r.audited).toEqual([]);
  });

  test('RED→GREEN: a phone that answered during the decode but died before it ended is not proof; nothing is sent', async () => {
    const gate = gatedFinal();
    const r = await rig({ engine: { transcribe: gate.transcribe } });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    gate.hold();
    await r.talk(3_000); // the pause is heard; still answering every unit while the decode waits
    gate.release();
    await settle();
    await r.talk(3_000, { dead: true });
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'cancelled', code: 'phone_silent' });
  });
});

describe('the voice stream: bounded memory and empty words (review 2481, d and b)', () => {
  test('RED→GREEN: audio piling up behind a stuck engine call is capped, not kept without bound', async () => {
    let calls = 0;
    const r = await rig({
      engine: {
        detectSpeech: async samples => {
          calls += 1;
          return calls === 1 ? [] : await new Promise<readonly VoiceSpan[]>(() => fakeSpans(samples));
        },
      },
    });
    r.start(test_);
    for (let at = 0; at < 140_000; at += 200) await r.talk(200, { loud: true });
    const held = (r.stream as unknown as { samples: SampleBuffer }).samples.length;
    expect(held).toBeLessThanOrEqual((120 + 5) * 16_000);
    expect(held).toBeGreaterThan(100 * 16_000);
  }, 60_000);

  test('RED→GREEN: a decode that is only punctuation is no words, and nothing is sent', async () => {
    const r = await rig({ engine: { transcribe: async () => ({ text: ' . ', decodeMs: 1, realTimeFactor: 0 }) } });
    r.start(chat);
    await turn(r);
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'no_words' });
  });
});

describe('the voice stream: one chat per FERRET, however it is named (review 2481, a)', () => {
  const names = async (reference: string): Promise<string | undefined> =>
    reference === 'joslin' || reference === 'fer-1' ? 'fer-1' : undefined;

  test('RED→GREEN: a callsign and the id are the same ferret: the second stream is voice_busy', async () => {
    const registry = new StreamRegistry();
    const first = await rig({ registry, resolveFerret: names });
    first.start({ ...chat, ferretId: 'fer-1' });
    await first.talk(400);
    const second = await rig({ registry, resolveFerret: names });
    second.start({ ...chat, ferretId: 'joslin' });
    await second.talk(200);
    expect(second.snapshot().error).toMatchObject({ code: 'voice_busy' });
    expect(second.closes.at(-1)).toEqual(STREAM_CLOSES.busy);
  });

  test('the message goes to the resolved id, and that id is what is audited', async () => {
    const r = await rig({ resolveFerret: names });
    r.start({ ...chat, ferretId: 'joslin' });
    await turn(r);
    expect(r.sent[0]).toMatchObject({ ferretId: 'fer-1' });
    expect(r.audited).toEqual(['fer-1']);
  });

  test('a name no single ferret goes by is refused out loud', async () => {
    const r = await rig({ resolveFerret: names });
    r.start({ ...chat, ferretId: 'nobody' });
    await settle();
    expect(r.snapshot().error).toMatchObject({ code: 'ferret_unknown' });
    expect(r.closes).toHaveLength(1);
  });

  test('a resolver that fails is a name no single ferret goes by', async () => {
    const r = await rig({
      resolveFerret: async () => {
        throw new Error('ferrets are not answering');
      },
    });
    r.start(chat);
    await settle();
    expect(r.snapshot().error).toMatchObject({ code: 'ferret_unknown' });
  });

  test('a stream that ended while the name was being resolved does not keep the ferret', async () => {
    const registry = new StreamRegistry();
    let answer: (id: string) => void = () => undefined;
    const slow = await rig({
      registry,
      resolveFerret: () => new Promise<string>(resolve => (answer = resolve)),
    });
    slow.start(chat);
    slow.stream.close();
    answer('fer-1');
    await settle();
    expect(registry.claimFerret('fer-1')).toBeDefined();
  });
});

/** An engine that streams: one turn at a time (the next waits until this one is finished or cancelled), as Google's does. */
function streamingEngine(script: { finish?: () => Promise<void> } = {}) {
  const log = { opened: 0, pushed: [] as number[], finished: 0, cancelled: 0, waited: 0 };
  let held = false;
  const waiters: (() => void)[] = [];
  const release = (): void => {
    held = false;
    waiters.shift()?.();
  };
  const openTurn: StreamParts['engine']['openTurn'] = async () => {
    if (held) {
      log.waited += 1;
      await new Promise<void>(resolve => waiters.push(resolve));
    }
    held = true;
    log.opened += 1;
    let heard = 0;
    return {
      push: async samples => {
        log.pushed.push(samples.length);
        heard += samples.length;
        return `${WORDS.slice(0, Math.max(1, Math.min(WORDS.length, Math.floor(heard / 8_000)))).join(' ')}`;
      },
      finish: async () => {
        await script.finish?.();
        log.finished += 1;
        release();
        return { text: 'please check the build', decodeMs: 5, realTimeFactor: 0.05 };
      },
      cancel: () => {
        log.cancelled += 1;
        release();
      },
    };
  };
  return { log, engine: { openTurn } };
}

describe('the voice stream: a turn is a stream, heard as it is spoken', () => {
  test('RED→GREEN: the stream is given the audio once, in order, shows its words while the person speaks, and only finishes at the pause', async () => {
    const live = streamingEngine();
    const r = await rig({ engine: live.engine });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    expect(r.snapshots().some(item => item.words !== undefined && !item.words.final)).toBe(true); // words before the pause
    expect(live.log.finished).toBe(0);
    await r.talk(3_000);
    expect(live.log.opened).toBe(1);
    expect(live.log.finished).toBe(1);
    // Every sample from where the voice began to the end of the turn went in, none twice: the pushes are contiguous.
    const given = live.log.pushed.reduce((sum, length) => sum + length, 0);
    expect(given).toBeGreaterThan(2_500 * 16);
    expect(given).toBeLessThan(5_500 * 16);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toContain('(voice) please check the build');
    expect(r.snapshot().last).toEqual({ turn: 1, outcome: 'sent', sendId: 'abc123:1' });
  });

  test('V-B38 RED→GREEN: a turn that does not finish in time is GIVEN UP, so the next turn is not made to wait behind it', async () => {
    let stuck = true;
    const live = streamingEngine({ finish: () => (stuck ? new Promise<void>(() => undefined) : Promise.resolve()) });
    const r = await rig({ engine: live.engine });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(15_000); // the final decode never answers: its budget runs out and the turn is lost, out loud
    expect(r.snapshot().last).toMatchObject({ outcome: 'failed', code: 'engine_timeout' });
    expect(live.log.cancelled).toBe(1);
    // The next turn takes the engine at once: it was freed by the cancel, not by the stuck call coming back.
    stuck = false;
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(live.log.waited).toBe(0);
    expect(live.log.opened).toBe(2);
    expect(r.sent).toHaveLength(1);
  });

  test('V-B38 RED→GREEN: a speech host that stopped loses that turn only: the stream stays open, and the next turn is sent', async () => {
    const stopped = new ChildStopped('The speech engine stopped: it crashed (SIGSEGV).');
    let fail = true;
    const live = streamingEngine();
    const r = await rig({
      engine: {
        openTurn: async () => {
          const turn = await live.engine.openTurn();
          return {
            ...turn,
            finish: async () => {
              if (!fail) return await turn.finish();
              fail = false;
              turn.cancel();
              throw stopped;
            },
          };
        },
      },
    });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'failed', code: 'engine_stopped' });
    expect(r.snapshot().error).toBeUndefined();
    expect(r.closes).toEqual([]);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.sent).toHaveLength(1);
  });

  test('a stop while the audio is being given loses the turn, not the stream', async () => {
    const live = streamingEngine();
    let fails = 1;
    const r = await rig({
      engine: {
        openTurn: async () => {
          const turn = await live.engine.openTurn();
          return {
            ...turn,
            push: async samples => {
              if (fails-- > 0) {
                turn.cancel();
                throw new ChildStopped('The speech engine stopped: it was ended by the system.');
              }
              return await turn.push(samples);
            },
          };
        },
      },
    });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.snapshots().some(item => item.last?.code === 'engine_stopped')).toBe(true); // that turn was lost, out loud
    expect(r.closes).toEqual([]);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.sent.length).toBeGreaterThanOrEqual(1);
  });

  test('a stream that ends mid-turn frees the engine for the next stream at once', async () => {
    const live = streamingEngine();
    const r = await rig({ engine: live.engine });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    r.stream.close();
    await settle();
    expect(live.log.cancelled).toBe(1);
  });
});

describe('the voice stream: the final decode starts in the pause, not at its end (voice latency)', () => {
  test('RED→GREEN: voice that comes back after 0.6 s outdates the early decode; the whole turn is decoded and sent once', async () => {
    const r = await rig();
    r.start(chat);
    await r.talk(1_500);
    await r.talk(1_500, { loud: true });
    await r.talk(400); // a short pause (under the 0.6 s that ends a turn)…
    await r.talk(2_500, { loud: true }); // …and the person goes on
    await r.talk(3_000);
    expect(r.sent).toHaveLength(1);
    const words = (r.sent[0]?.message ?? '').split(' ').length - 1; // "(voice)" is not a word
    expect(words).toBeGreaterThan(3); // the 1.5 s early decode says 3 words; the whole turn (4 s) says 8
  });

  test('an early decode is not proof of the phone: a phone that died at the pause still sends nothing', async () => {
    const r = await rig();
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(600);
    await r.talk(3_000, { dead: true });
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'cancelled', code: 'phone_silent' });
  });

  test('a turn longer than the interim limit is still decoded once, at the pause', async () => {
    const r = await rig();
    r.start(chat);
    await r.talk(1_500);
    await r.talk(7_000, { loud: true });
    const before = r.transcribed.length;
    await r.talk(3_000);
    expect(r.transcribed).toHaveLength(before + 1);
    expect(r.sent).toHaveLength(1);
  });
});

describe('the voice stream: interim decodes are best-effort on a busy machine (engine_behind)', () => {
  /** A busy box: every decode takes `ms` of the stream's own clock, and no two decodes run at once. */
  const busy = (ms: number) => {
    const state = { running: 0, overlapped: 0, started: 0 };
    return {
      state,
      engine: (clock: { after: (delay: never, fn: () => void) => () => void }) => ({
        transcribe: async (samples: Float32Array) => {
          state.started += 1;
          state.running += 1;
          if (state.running > 1) state.overlapped += 1;
          await new Promise<void>(resolve => clock.after(ms as never, resolve));
          state.running -= 1;
          return { text: `heard ${samples.length}`, decodeMs: ms, realTimeFactor: 1 };
        },
      }),
    };
  };
  const slowRig = async (ms: number, options: { send?: StreamParts['send'] } = {}) => {
    const load = busy(ms);
    // The engine needs the rig's clock, which the rig makes: a late-bound clock hands it over.
    let clock: { after: (delay: never, fn: () => void) => () => void } | undefined;
    const r = await rig({
      ...options,
      engine: load.engine({ after: (delay, fn) => (clock as NonNullable<typeof clock>).after(delay, fn) }),
    });
    clock = r.clock as never;
    return { r, load };
  };

  test('RED→GREEN: an interim decode that takes 3 s does not lose the turn: it is sent once', async () => {
    const { r } = await slowRig(3_000);
    r.start(chat);
    await r.talk(1_500);
    await r.talk(4_000, { loud: true }); // an interim decode starts after 1.2 s of speech and takes 3 s
    await r.talk(8_000);
    expect(
      r.snapshots().some(item => item.last?.code === 'engine_behind' || item.error?.code === 'engine_behind'),
    ).toBe(false);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toMatchObject({ sendId: 'abc123:1' });
    expect(r.snapshot().last).toEqual({ turn: 1, outcome: 'sent', sendId: 'abc123:1' });
  });

  test('interim decodes are never queued: one at a time, and the engine is left alone as long as it was kept busy', async () => {
    const { r, load } = await slowRig(3_000);
    r.start(test_);
    await r.talk(1_500);
    await r.talk(4_800, { loud: true });
    expect(load.state.overlapped).toBe(0);
    // Back to back, a 3 s engine would be asked 4 times in the 4.8 s of speech plus 3 s of decode; it is asked twice at most.
    expect(load.state.started).toBeLessThanOrEqual(2);
  });

  test('the pause is still heard while an interim decode runs: the turn ends at the pause, not later', async () => {
    const { r } = await slowRig(3_000);
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_000, { loud: true });
    await r.talk(9_000); // the interim decode (3 s) is still running at the pause; everything after is scanned in full
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().last).toMatchObject({ turn: 1, outcome: 'sent' });
  });

  test('a turn is lost only when the FINAL decode cannot finish within its own deadline', async () => {
    const { r } = await slowRig(30_000);
    r.start(test_);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(12_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'failed', code: 'engine_timeout' });
    expect(r.sent).toEqual([]);
  });
});

describe('the voice stream: a stream that could not be opened', () => {
  test('a stop while the stream is being opened loses that turn only, and giving the turn up does not trip over the failed open', async () => {
    let fails = 1;
    const live = streamingEngine();
    const r = await rig({
      engine: {
        openTurn: async () => {
          if (fails-- > 0) throw new ChildStopped('The speech engine stopped: it crashed (SIGSEGV).');
          return await live.engine.openTurn();
        },
      },
    });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.snapshots().some(item => item.last?.code === 'engine_stopped')).toBe(true);
    expect(r.closes).toEqual([]);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.sent.length).toBeGreaterThanOrEqual(1); // the lost turn is not sent, a later one is
  });
});

describe('the voice stream: another chat holds the one transcriber', () => {
  test('a turn that waited out the lease is lost alone: the stream stays open and the next turn is served', async () => {
    let waits = 1;
    const live = streamingEngine();
    const r = await rig({
      engine: {
        openTurn: async () => {
          if (waits-- > 0) throw new TurnUnavailable('Another voice chat is still being turned into words.');
          return await live.engine.openTurn();
        },
      },
    });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.snapshots().some(item => item.last?.code === 'engine_behind')).toBe(true);
    expect(r.closes).toEqual([]);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.sent.length).toBeGreaterThanOrEqual(1);
  });
});

describe('the voice stream: Mute does not acknowledge speech the machine has not looked at', () => {
  test('voiced units buffered before the mute stay outstanding until a pass has looked at them; the utterance is then delivered once', async () => {
    // The first voice check is slow: units 13-22 (a voice) arrive and the person mutes while it is still running.
    let release!: () => void;
    const slow = new Promise<void>(resolve => (release = resolve));
    let calls = 0;
    const r = await rig({
      engine: {
        detectSpeech: async samples => {
          calls += 1;
          // Call 1 is the model warm-up; call 2 is the first pass over the silence.
          if (calls === 2) await slow;
          return fakeSpans(samples);
        },
      },
    });
    r.start(chat);
    await r.talk(480); // units 1-12: silence; the pass over them is the slow one
    await r.talk(400, { loud: true }); // units 13-22
    await r.talk(280, { control: 'muted' }); // units 23-29
    expect(calls).toBe(2);
    release();
    await r.talk(40, { control: 'muted' });
    await r.talk(4_000, { control: 'muted' });
    // The pass that was running had looked at what it read (the silence), never the voice behind it: no snapshot without a turn claims more.
    for (const each of r.snapshots()) if (each.turn === 0) expect(each.scanned ?? 0).toBeLessThanOrEqual(12);
    // The next pass found the voice, the muting ended that utterance, and it was delivered once.
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().last).toMatchObject({ turn: 1, outcome: 'sent' });
    expect(r.snapshot().scanned ?? 0).toBeGreaterThanOrEqual(30);
  });

  test('with the idle buffer already full, voice sent during a held pass and then muted is never trimmed away or called scanned', async () => {
    // The idle buffer keeps 1.5 s; a pass that read the full buffer is held while 400 ms of voice arrives and the person mutes.
    let hold = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    let held = false;
    const r = await rig({
      engine: {
        detectSpeech: async samples => {
          if (hold && !held) {
            held = true;
            await gate;
          }
          return fakeSpans(samples);
        },
      },
    });
    r.start(chat);
    await r.talk(4_000); // plenty of silence: the idle buffer is full
    hold = true;
    await r.talk(200); // the next pass reads the full buffer and is held
    expect(held).toBe(true);
    await r.talk(400, { loud: true }); // the voice, behind the held pass
    await r.talk(280, { control: 'muted' });
    release();
    await r.talk(40, { control: 'muted' });
    await r.talk(4_000, { control: 'muted' });
    // No snapshot without a turn claims the voice was scanned: the held pass only read the silence in front of it.
    const received = Math.ceil((4_000 + 200) / 40);
    for (const each of r.snapshots()) if (each.turn === 0) expect(each.scanned ?? 0).toBeLessThanOrEqual(received);
    // The next pass found the voice, and it was delivered once.
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().last).toMatchObject({ turn: 1, outcome: 'sent' });
  });

  test('a mute with nothing buffered acknowledges every unit received, as before', async () => {
    const r = await rig();
    r.start(chat);
    await r.talk(1_000);
    await r.talk(1_000, { control: 'muted' });
    expect(r.snapshot().turn).toBe(0);
    expect(r.snapshot().scanned ?? -1).toBeGreaterThanOrEqual(Math.ceil(1_000 / 40) + Math.ceil(1_000 / 40) - 8); // a unit counts once its sound is decoded: a unit or two behind
  });
});

describe('V-2: the v2 wire, per link class', () => {
  const classA = { t: 'start', v: 2, codec: 'opus', class: 'a', purpose: 'test' } as const;

  test('a v1 start, and a start with no codec or class, end with a protocol error', async () => {
    for (const record of [
      { t: 'start', v: 1, purpose: 'test' },
      { t: 'start', v: 2, purpose: 'test' },
      { t: 'start', v: 2, codec: 'raw', class: 'clean', purpose: 'test' },
    ]) {
      const r = await rig();
      r.start(record);
      expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.protocol);
    }
  });

  test('a class A stream: one downlink size (912 B) and one uplink size (112 B), and a clean-sized unit is refused', async () => {
    const r = await rig();
    r.start(classA);
    await r.clock.advance(400);
    expect(r.frames.length).toBeGreaterThan(0);
    expect(r.frames.every(frame => frame.byteLength === downlinkUnitBytesOf('a'))).toBe(true);
    r.stream.fromClient(uplink('a', { loud: true }));
    expect(r.closes).toEqual([]);
    r.stream.fromClient(uplink('clean'));
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.protocol);
  });

  test('a unit that carries no sound (and is not the end) is a protocol error', async () => {
    const r = await rig();
    r.start(test_);
    r.stream.fromClient(encodeUplinkUnit('clean', { packet: new Uint8Array(0), control: 'none', echo: undefined }));
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.protocol);
  });

  test('the codec is opened in the class the start named, and closed when the stream ends', async () => {
    const codecs = fakeCodecs();
    const r = await rig({ codecs });
    r.start(classA);
    expect(codecs.opened.map(each => each.linkClass)).toEqual(['a']);
    expect(codecs.opened[0]?.closed).toBe(false);
    r.stream.close();
    expect(codecs.opened[0]?.closed).toBe(true);
  });

  test('a codec that stops ends the stream with a sentence, never a silent stall', async () => {
    const codecs = fakeCodecs();
    const r = await rig({ codecs });
    r.start(test_);
    await r.talk(200);
    codecs.failDecodes();
    await r.talk(200, { loud: true });
    expect(r.snapshots().some(snapshot => snapshot.error?.code === 'codec_failed')).toBe(true);
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.failed);
  });

  test('a decode that answers fewer samples than the packets hold is a codec failure, not a short turn', async () => {
    const codecs = fakeCodecs();
    const r = await rig({ codecs });
    r.start(test_);
    await r.talk(600);
    codecs.shortDecodes();
    await r.talk(200, { loud: true });
    expect(r.snapshots().some(snapshot => snapshot.error?.code === 'codec_failed')).toBe(true);
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.failed);
  });

  test('a turn is heard through the codec: speech then a pause becomes words', async () => {
    const r = await rig();
    r.start(test_);
    await r.talk(600);
    await r.talk(1_200, { loud: true });
    await r.talk(2_000);
    expect(r.snapshots().some(snapshot => snapshot.words?.final === true)).toBe(true);
  });
});

describe('a backchannel said over the reply is not a message (noise plan, N1)', () => {
  /** The machine's voice: 0.1 s of sound per character, so a line's length is read off its text. */
  const voice = (): NonNullable<StreamParts['reply']> => ({
    view: async () => ({ state: 'ready' }) as Awaited<ReturnType<NonNullable<StreamParts['reply']>['view']>>,
    warm: async () => undefined,
    speak: async text => ({ samples: new Float32Array(text.length * 1_600).fill(0.5), speakMs: 10 }),
  });
  const chatWithVoice = { ...chat, reply: 'machine' } as const;
  const say = (r: Rig, text: string): void => r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text }));
  /** The person talks for 2.5 s, then pauses until the turn ends. */
  const talkThenPause = async (r: Rig): Promise<void> => {
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
  };
  const decoding = (text: string) => ({
    engine: { transcribe: async () => ({ text, decodeMs: 1, realTimeFactor: 0 }) },
  });
  const LONG =
    'This is a long reply that the machine is still speaking while the person says something over it, so it plays on.';

  test('"Mm-hm." over a playing reply is dropped as a backchannel, and the ferret is told nothing', async () => {
    const r = await rig({ ...decoding('Mm-hm.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000);
    await talkThenPause(r);
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'backchannel' });
  });

  test('the very same "Mm-hm." once the reply is over is a real answer and is sent', async () => {
    const r = await rig({ ...decoding('Mm-hm.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, 'Done.');
    // The line is 0.6 s of sound; everything it held has gone down and played out long before the person speaks.
    await r.talk(4_000);
    await talkThenPause(r);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toBe('(voice mode on) (voice) Mm-hm.');
  });

  test('real words over the reply are sent as always, and so is a stop word with more in it', async () => {
    for (const said of ['Actually change the name instead', 'Stop, use the other file']) {
      const r = await rig({ ...decoding(said), reply: voice() });
      r.start(chatWithVoice);
      await r.talk(600);
      say(r, LONG);
      await r.talk(1_000);
      await talkThenPause(r);
      expect(r.sent).toHaveLength(1);
      expect(r.sent[0]?.message).toBe(`(voice mode on) (voice) ${said}`);
      expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    }
  });

  test.each(['Stop.', 'wait', 'Hold on.'])(
    'a bare %p over a playing reply is the cut itself: dropped, and the ferret is not sent it',
    async said => {
      const r = await rig({ ...decoding(said), reply: voice() });
      r.start(chatWithVoice);
      await r.talk(600);
      say(r, LONG);
      await r.talk(1_000);
      await talkThenPause(r);
      expect(r.sent).toEqual([]);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    },
  );

  test.each(['No.', 'no', 'No!'])(
    'a bare %p over a playing reply is an answer: it is sent to the ferret',
    async said => {
      const r = await rig({ ...decoding(said), reply: voice() });
      r.start(chatWithVoice);
      await r.talk(600);
      say(r, LONG);
      await r.talk(1_000);
      await talkThenPause(r);
      expect(r.sent).toHaveLength(1);
      expect(r.sent[0]?.message).toBe(`(voice mode on) (voice) ${said}`);
      expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    },
  );

  test('a bare "Stop." with nothing playing is sent as always', async () => {
    const r = await rig({ ...decoding('Stop.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    await talkThenPause(r);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toBe('(voice mode on) (voice) Stop.');
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
  });

  test('a "Yes" said while the reply is only being made (no sound has played yet) is an answer and is sent', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const slow: NonNullable<StreamParts['reply']> = {
      ...voice(),
      speak: async text => {
        await gate;
        return { samples: new Float32Array(text.length * 1_600).fill(0.5), speakMs: 10 };
      },
    };
    const r = await rig({ ...decoding('Yes.'), reply: slow });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000);
    await talkThenPause(r);
    release();
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toBe('(voice mode on) (voice) Yes.');
  });

  test('a "Yes" said right after the person hushed the reply is an answer and is sent (review 3358 fix1, 2)', async () => {
    const r = await rig({ ...decoding('Yes.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000);
    // The phone stopped its player and sent the hush; the machine still had sound of this reply on its way a moment ago.
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }));
    await talkThenPause(r);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toContain('(voice) Yes.');
  });

  test('a "Yes" said just after the last sound played out is an answer and is sent (review 3358 fix1, 2)', async () => {
    const r = await rig({ ...decoding('Yes.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    // "Done, any questions?" is 2 s of sound: it has gone down by 2.6 s and played out by about 2.8 s.
    say(r, 'Done, any questions?');
    await r.talk(2_400);
    // Well inside a second of the last sound going down, but after the phone finished playing it.
    await talkThenPause(r);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toBe('(voice mode on) (voice) Yes.');
  });

  test('a hush stops the run: the next reply\'s sound does not make a "Yes" said before it look like overlap', async () => {
    const r = await rig({ ...decoding('Yes.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000);
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }));
    // A new reply starts at once, under the person who is already answering.
    say(r, LONG);
    await talkThenPause(r);
    expect(r.sent).toHaveLength(1);
  });

  test('a "Yes" that reached the machine before any reply sound stays an answer through an uplink gap while the scan is held (review 3358 fix2, 2)', async () => {
    // The speech scan is held (a busy engine) from just before the "Yes" arrives until after the gap.
    let held: Promise<void> | undefined;
    let release: () => void = () => undefined;
    const r = await rig({
      engine: {
        ...decoding('Yes.').engine,
        detectSpeech: async samples => {
          if (held !== undefined) await held;
          return fakeSpans(samples);
        },
      },
      reply: voice(),
    });
    r.start(chatWithVoice);
    await r.talk(600);
    held = new Promise<void>(resolve => {
      release = resolve;
    });
    // "Yes" is in the machine's buffer before the reply has made any sound.
    await r.talk(400, { loud: true });
    say(r, LONG);
    // The uplink goes quiet for 1.4 s while seven 200 ms units of the reply go down.
    for (let unit = 0; unit < 7; unit += 1) await r.clock.advance(200);
    held = undefined;
    release();
    await r.talk(3_000);
    expect(r.snapshots().some(snapshot => snapshot.audio !== undefined)).toBe(true);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toBe('(voice mode on) (voice) Yes.');
  });
  // ─── review 3361, 2: the audio timeline. A device that declares it marks each unit captured while its reply was HEARD, so
  // a delay on the uplink, constant or not, cannot move a "yes" said before the reply into it. ────────────────────────────────
  const onTimeline = { ...chatWithVoice, timeline: 1 } as const;
  /** Units that were held up on the way and arrive all at once (a variable delay), each as the device captured it. */
  const burst = async (r: Rig, units: number, options: { loud?: boolean; heard?: boolean } = {}): Promise<void> => {
    const latest = r.frames.at(-1);
    const echo = latest === undefined ? undefined : snapshotOf(latest).nonce;
    for (let unit = 0; unit < units; unit += 1) r.stream.fromClient(uplink('clean', { ...options, echo }));
    await settle();
  };

  test('a constant 1.2 s uplink delay: a "Yes" said before the reply was heard is an answer and is sent (review 3361, 2)', async () => {
    const r = await rig({ ...decoding('Yes.'), reply: voice() });
    r.start(onTimeline);
    await r.talk(1_800);
    say(r, LONG);
    // Every unit arrives 1.2 s after it was captured: for the next second they hold the quiet from before the reply was queued.
    await r.talk(1_000);
    // Then "Yes", captured 200 ms BEFORE the machine queued the reply, so the device had heard none of it.
    await r.talk(1_200, { loud: true });
    await r.talk(3_000);
    expect(r.snapshots().some(snapshot => snapshot.audio !== undefined)).toBe(true);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toBe('(voice mode on) (voice) Yes.');
  });

  test('a constant 1.2 s uplink delay: an "Mm-hm" captured while the reply was heard is still dropped (review 3361, 2)', async () => {
    const r = await rig({ ...decoding('Mm-hm.'), reply: voice() });
    r.start(onTimeline);
    await r.talk(1_800);
    say(r, LONG);
    await r.talk(1_000);
    // The reply reached the device: from here every unit it captures is marked heard, the quiet before the "Mm-hm" included.
    await r.talk(1_000, { heard: true });
    await r.talk(1_200, { loud: true, heard: true });
    await r.talk(3_000, { heard: true });
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'backchannel' });
  });

  test('a variable uplink delay: a "Yes" held up and delivered in a burst is sent, an "Mm-hm" marked heard is dropped (review 3361, 2)', async () => {
    for (const [said, heard, outcome] of [
      ['Yes.', false, 'sent'],
      ['Mm-hm.', true, 'dropped'],
    ] as const) {
      const r = await rig({ ...decoding(said), reply: voice() });
      r.start(onTimeline);
      await r.talk(1_200);
      say(r, LONG);
      // The uplink stalls for 1.4 s while the reply goes down, then the 35 units captured meanwhile arrive together: 0.4 s of
      // quiet, then the person speaking. Then it stalls 0.6 s more, and catches up again.
      for (let tick = 0; tick < 7; tick += 1) await r.clock.advance(200);
      await burst(r, 10, { heard });
      await burst(r, 25, { loud: true, heard });
      for (let tick = 0; tick < 3; tick += 1) await r.clock.advance(200);
      await burst(r, 15, { loud: true, heard });
      await r.talk(3_000, { heard });
      expect(r.snapshot().last).toMatchObject({ outcome });
      expect(r.sent).toHaveLength(outcome === 'sent' ? 1 : 0);
    }
  });

  test('a device on the audio timeline that never marked a unit heard never has its "yeah" dropped (review 3361, 2)', async () => {
    const r = await rig({ ...decoding('Yeah.'), reply: voice() });
    r.start(onTimeline);
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000);
    await talkThenPause(r);
    expect(r.sent).toHaveLength(1);
  });

  test('a stream with no machine voice never drops a "yeah": there is no reply of its to talk over', async () => {
    const r = await rig(decoding('Yeah.'));
    r.start(chat);
    await r.talk(600);
    await talkThenPause(r);
    expect(r.sent).toHaveLength(1);
  });

  // ─── voice echo fix: the reply's own words heard back through the microphone are not a message. Every line is invented
  // (a 2-word echo cut from the start of a longer line). ─────────────────────────────────────────────────────────────────────
  const ECHO_LINE = '…from Cedar Hall, which hosts the chess club every Thursday evening.';
  const SAID_BACK = 'From Cedar.';
  const LAST_WORDS = 'club every Thursday evening';
  const heardBack = async (
    said: string,
    options: { waitMs?: number; cut?: boolean; line?: string } = {},
  ): Promise<Rig> => {
    const r = await rig({ ...decoding(said), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, options.line ?? ECHO_LINE);
    await r.talk(1_000);
    // The phone stopped its reply on the echo: the hush with its cut reaches the machine before the turn ends.
    if (options.cut === true) r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }));
    if (options.waitMs !== undefined) await r.talk(options.waitMs);
    await talkThenPause(r);
    return r;
  };

  test('the first words of the line, heard back over it, are dropped as an echo and the ferret is sent nothing', async () => {
    const r = await heardBack(SAID_BACK);
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo' });
  });

  test('a cut that hushed the reply first does not erase what the echo is compared with', async () => {
    const r = await heardBack(SAID_BACK, { cut: true });
    // The cut's own note ("[cut after: …]") may go on its own; the echo is never sent as the person's words.
    expect(r.sent.filter(each => each.message.includes('(voice)'))).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo' });
  });

  test('the echo is counted in the log, never its words', async () => {
    const logged: { message: string; fields?: Record<string, unknown> }[] = [];
    const r = await rig({
      ...decoding(SAID_BACK),
      reply: voice(),
      log: { info: (message, fields) => void logged.push({ message, fields }) },
    });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, ECHO_LINE);
    await r.talk(1_000);
    await talkThenPause(r);
    const echoed = logged.filter(entry => entry.message === 'voice.stream.echo_dropped');
    expect(echoed).toHaveLength(1);
    expect(echoed[0]?.fields).toMatchObject({ words: 2 });
    expect(JSON.stringify(logged)).not.toContain('Cedar');
  });

  test('the last words of the line, whose onset is just after its last sound, are an echo; the same words long after are sent', async () => {
    const near = await heardBack(LAST_WORDS, { waitMs: ECHO_LINE.length * 100 - 1_000 + 1_000 });
    expect(near.sent).toEqual([]);
    expect(near.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo' });
    const far = await heardBack(LAST_WORDS, { waitMs: ECHO_LINE.length * 100 - 1_000 + 4_000 });
    expect(far.sent).toHaveLength(1);
    expect(far.sent[0]?.message).toBe(`(voice mode on) (voice) ${LAST_WORDS}`);
  });

  test('speech that differs, or adds real words of its own, over the reply is still sent', async () => {
    for (const said of ['Actually change the name instead', 'From Cedar but where do I park', 'No.']) {
      const r = await heardBack(said);
      expect(r.sent).toHaveLength(1);
      expect(r.sent[0]?.message).toBe(`(voice mode on) (voice) ${said}`);
    }
  });

  test.each([
    [
      'a correction with a changed value',
      'Please switch to production',
      'Please switch to staging, then run all of the tests.',
    ],
    ['a standalone command the reply also said', 'Continue', "I'll continue with the tests once this one is done."],
  ])('%s over the reply is sent (review 3378, 1)', async (_name, said, line) => {
    const r = await heardBack(said, { line });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toBe(`(voice mode on) (voice) ${said}`);
  });

  test('a replacement reply does not inherit the cut reply’s words (review 3378, 3)', async () => {
    const said = 'Close the window';
    const r = await rig({ ...decoding(said), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, 'Close the window and the door, then lock up.');
    await r.talk(1_000);
    // The page cut it, and a replacement about settings starts at once, well inside the cut reply's echo tail.
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }));
    r.stream.fromClient(
      encodeSpeakFrame({ t: 'speak', id: 1, text: 'Your settings are saved, and the theme is dark now.' }),
    );
    await r.talk(1_000);
    await talkThenPause(r);
    expect(r.sent.filter(each => each.message.includes('(voice)')).map(each => each.message)).toEqual([
      `(voice mode on) (voice) ${said}`,
    ]);
  });

  // The reply came back misheard (not word for word) with the person's own words in it: only the person's are sent.
  const MISHEARD_LINE =
    'Sea otters live all along the Pacific coast of North America and they depend on dense fur to keep warm.';
  const MIXED = 'Live all all along the Pacific coast of North America. No, Mario, use the staging database.';

  test('a turn of misheard echo and the person’s words sends only the person’s words', async () => {
    const r = await heardBack(MIXED, { line: MISHEARD_LINE });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toBe('(voice mode on) (voice) No, Mario, use the staging database.');
  });

  test('the person’s words are what is shown, and the log counts words only', async () => {
    const logged: { message: string; fields?: Record<string, unknown> }[] = [];
    const r = await rig({
      ...decoding(MIXED),
      reply: voice(),
      log: { info: (message, fields) => void logged.push({ message, fields }) },
    });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, MISHEARD_LINE);
    await r.talk(1_000);
    await talkThenPause(r);
    expect(logged.filter(entry => entry.message === 'voice.stream.echo_trimmed')).toHaveLength(1);
    expect(JSON.stringify(logged)).not.toContain('Mario');
    // What the phone shows as the turn's final words is what was sent, not the whole heard transcript.
    const shown = r.snapshots().filter(snapshot => snapshot.words?.final === true);
    expect(shown.at(-1)?.words?.text).toBe('No, Mario, use the staging database.');
    expect(r.sent.map(each => each.message)).toEqual(['(voice mode on) (voice) No, Mario, use the staging database.']);
  });

  test('a misheard turn that is mostly echo is dropped as an echo', async () => {
    const r = await heardBack('Live all along the Pacific coast of North America', {
      line: MISHEARD_LINE,
    });
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo' });
  });

  test('a near-miss of a name over the reply is a correction and is sent', async () => {
    const said = 'Send the invite to Mario';
    const r = await heardBack(said, { line: 'Send the invite to Maria, then check your calendar.' });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toBe(`(voice mode on) (voice) ${said}`);
  });

  // Review 3397 round 1, both verdicts: every phrase pair through the machine's send path, as the exact message sent (or
  // dropped as an echo). Every line is invented.
  const OTTER =
    'Sea otters are one of the smallest marine mammals. They are the only mammals without a layer of blubber, so they depend on dense fur to keep warm. They live all along the Pacific coast of North America, and they eat sea urchins.';
  const MAMMALS =
    'Sea otters are one of the smallest marine mammals. They are the only mammals without a layer of blubber.';
  /** A turn that begins while the first sentence of {@link MAMMALS} is still playing. */
  const EARLY = 2_500;
  /**
   * When the turn begins (as `heardBack`'s wait): in the reply's last moments, once every piece of it has gone down as sound, as
   * a turn is compared with the piece playing when it began, the reply's later pieces, and those that ended within the tail.
   */
  const onsetIn = (line: string): number => (line === MAMMALS ? EARLY : Math.max(0, line.length * 100 - 2_500));
  const LIGHTS = 'The lights are blue across the northern ridge.';
  const STAGING = 'Please switch to staging, then run all of the tests.';
  const MIGRATION = 'The schema is ready. Do you want me to continue with the migration?';
  const TIMEOUT = 'I set it so the timeout is thirty seconds.';
  const ORIGIN = 'Then I will push the branch to origin.';
  test.each([
    // 1, B3: a word of the person's after the reply is sent; one that needs the reply's words around it is sent with them.
    [LIGHTS, 'The lights are blue across the northern ridge. Yes', 'Yes'],
    [LIGHTS, 'The lights are blue across the northern ridge. Continue', 'Continue'],
    [LIGHTS, 'The lights are blue across the northern ridge. Mario', 'Mario'],
    [STAGING, 'Please switch to production', 'Please switch to production'],
    [MIGRATION, 'Yes, continue with the migration', 'Yes, continue with the migration'],
    [MIGRATION, 'okay, continue with the migration', 'okay, continue with the migration'],
    ['Should I deploy to staging?', 'sure, deploy to staging', 'sure, deploy to staging'],
    [
      'Should I push it to the staging branch?',
      'yes push it to the staging branch',
      'yes push it to the staging branch',
    ],
    [TIMEOUT, 'the timeout is forty seconds', 'the timeout is forty seconds'],
    [TIMEOUT, 'set the timeout to forty seconds', 'set the timeout to forty seconds'],
    ['Next I will deploy to staging.', 'deploy to staging please', 'deploy to staging please'],
    [ORIGIN, 'push the branch to origin later', 'push the branch to origin later'],
    [
      'Then I will run the tests and push the branch to main.',
      'run the tests now and then push the branch to main',
      'run the tests now and then push the branch to main',
    ],
    [ORIGIN, 'no, push the branch to upstream', 'no, push the branch to upstream'],
    // 2, B1, B2: a number, a negation or a name is never taken by sound, joined, or eaten between echo words.
    [
      'Please open port 80 before running the test.',
      'Please open port 800 before running the test',
      'Please open port 800 before running the test',
    ],
    [LIGHTS, 'The lights are blue 40 across the northern ridge', 'The lights are blue 40 across the northern ridge'],
    [
      'The lights are blue across the northern ridge and the ocean is very cold.',
      'The lights are blue across the northern ridge. Not thirty, forty. The ocean is very cold',
      'Not thirty, forty',
    ],
    ['Send the invite to Maria.', 'Send the invite to Mario', 'Send the invite to Mario'],
    [OTTER, 'they live all along the pacific. Mario, not Maria. coast of north america', 'Mario, not Maria'],
    [MAMMALS, 'the smallest marine mammals. yes. they are the only mammals', 'yes'],
    // 3, B4: the person's words between echo are sent as said; a sentence that quotes the reply is sent whole.
    [
      'They live all along the Pacific coast of North America and they eat sea urchins.',
      'They live all along the Pacific. No, Mario, not Maria. North America and they eat sea urchins.',
      'No, Mario, not Maria',
    ],
    [OTTER, 'they live all along the pacific. No, Mario, not Maria. coast of North America', 'No, Mario, not Maria'],
    [
      'You can say open the staging database when ready.',
      'I would rather open the staging database tomorrow',
      'I would rather open the staging database tomorrow',
    ],
    // 4: pure echo is dropped.
    ['The water is very cold today.', 'The water is very very cold today', undefined],
    ['They depend on dense fur to keep warm.', 'dense for', undefined],
    ['Their fur grows thick and warm.', 'fur thick', undefined],
    [
      'We traveled north before breakfast.',
      'We traveled north before breakfast. We traveled north before breakfast.',
      undefined,
    ],
  ])('over %p, %p sends %p (3397 r1)', async (line, said, message) => {
    const r = await heardBack(said, { line, waitMs: onsetIn(line) });
    if (message === undefined) {
      expect(r.sent).toEqual([]);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo' });
    } else expect(r.sent.map(each => each.message)).toEqual([`(voice mode on) (voice) ${message}`]);
  });

  // A stop word that is all the person said, left once the echo goes, is the cut itself over the reply: dropped as when said
  // alone (the page has already stopped the reply on it).
  test.each([
    ['are one of the smallest marine mammals. Stop.', MAMMALS],
    ['the smallest marine mammals stop they are', MAMMALS],
    ['they live all along the pacific. Wait. coast', OTTER],
  ])('%p over the reply is the cut itself', async (said, line) => {
    const r = await heardBack(said, { line, waitMs: onsetIn(line) });
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
  });

  // Review 3397 round 2, both verdicts: every phrase pair through the send path, over the reply and in the tail just after its
  // last sound, as the exact message sent (or dropped as an echo). Every line is invented.
  const CACHE = 'I will enable the cache and restart the server, then upload the logs.';
  const MEMORY = 'I will increase the memory limit and make the repo public.';
  const FILES = 'Should I include the test files and export the report to staging?';
  const MIGRATE = 'Next we should migrate the users table to the new schema.';
  const RETRY = 'The upload failed. I can retry the upload now if you want.';
  const BACKUP = 'Done. I will run the backup today and email you the report.';
  const R2: readonly (readonly [string, string, string | undefined])[] = [
    // gpt 1, Opus B1: a changed name or an opposite word is the person's.
    ['Send the invoice to Carla before lunch.', 'Send the invoice to Karla before lunch.', undefined],
    ['Julia will bring the files over.', 'Julian will bring the files over.', undefined],
    ['Send the invite to Maria, then check your calendar.', 'send the invite to mario', undefined],
    [CACHE, 'disable the cache', undefined],
    [CACHE, 'Disable the cache.', undefined],
    [CACHE, 'download the logs', undefined],
    [MEMORY, 'decrease the memory limit', undefined],
    [FILES, 'exclude the test files', undefined],
    [FILES, 'import the report', undefined],
    [FILES, 'export the report to testing', undefined],
    [MIGRATE, 'migrate the orders table', undefined],
    ['I will schedule it for Monday morning before the standup.', 'schedule it for Monday evening', undefined],
    [RETRY, 'retry the download now', undefined],
    [LIGHTS, 'The lights are blue across the southern ridge', undefined],
    [LIGHTS, 'The lights are blue across the eastern ridge', undefined],
    // gpt 2, Opus B2: a changed first or last word; a separately said answer.
    ['The tool needs the old archive first.', 'The tool needs the old archive last.', undefined],
    [BACKUP, 'run the backup tomorrow', undefined],
    [BACKUP, 'Run the backup tonight', undefined],
    [RETRY, 'retry the upload tomorrow', undefined],
    [MIGRATE, 'rename the users table', undefined],
    ['We can use the side entrance, and then head upstairs.', 'We can use the side entrance. Thanks.', 'Thanks.'],
    ['At the end of the survey the answer was no.', 'At the end of the survey the answer was no. No.', 'No.'],
    // gpt 3: a long quote inside one request.
    [
      'I will open the staging database and run the maintenance script in the morning.',
      'Please do not open the staging database and run the maintenance script after Noah signs off.',
      undefined,
    ],
    // gpt 4: short exact echo and a number written either way are dropped.
    ['We will meet on the lower and upper floors in the afternoon.', 'lower floors', ''],
    ['The price is twenty five dollars plus tax.', 'The price is 25 dollars plus tax.', ''],
  ];
  const sends = (said: string, message: string | undefined): string | undefined =>
    message === undefined ? said : message === '' ? undefined : message;
  test.each(R2)('over %p, %p (3397 r2)', async (line, said, message) => {
    const r = await heardBack(said, { line, waitMs: onsetIn(line) });
    const sent = sends(said, message);
    if (sent === undefined) {
      expect(r.sent).toEqual([]);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo' });
    } else expect(r.sent.map(each => each.message)).toEqual([`(voice mode on) (voice) ${sent}`]);
  });
  test.each(R2)('just after %p, %p (3397 r2)', async (line, said, message) => {
    const r = await heardBack(said, { line, waitMs: line.length * 100 });
    if (r.snapshot().last === undefined) await r.talk(4_000);
    const sent = sends(said, message);
    if (sent === undefined) {
      expect(r.sent).toEqual([]);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo' });
    } else expect(r.sent.map(each => each.message)).toEqual([`(voice mode on) (voice) ${sent}`]);
  });

  test.each([
    [
      'echo and the person',
      'Are one of the smallest marine mammals. Logs folder please.',
      'Please check the logs folder please.',
    ],
    ['nothing but echo', 'Are one of the smallest marine mammals.', 'Please check the'],
  ])(
    'held words and a second take of %s are sent once, the held words never filtered again (3397 r2)',
    async (_name, take, sent) => {
      let opened = 0;
      const texts = ['Please check the', take];
      const r = await rig({
        reply: voice(),
        engine: {
          openTurn: async () => {
            const text = texts[Math.min(opened, texts.length - 1)] ?? '';
            opened += 1;
            return { push: async () => undefined, finish: async () => said(text), cancel: () => undefined };
          },
        },
      });
      r.start(chatWithVoice);
      await r.talk(600);
      say(r, OTTER);
      await r.talk(1_500);
      await r.talk(1_500, { loud: true });
      await r.talk(1_200);
      expect(r.sent).toEqual([]);
      await r.talk(1_500, { loud: true });
      await r.talk(4_000);
      expect(r.sent.map(each => each.message)).toEqual([`(voice mode on) (voice) ${sent}`]);
      const shown = r.snapshots().filter(snapshot => snapshot.words?.final === true);
      expect(shown.at(-1)?.words?.text).toBe(sent);
    },
  );

  test('a stop word said apart from the echo is the cut over the reply and the person’s words just after it (3397 r2)', async () => {
    const line = 'We found the cause of the issue before lunch.';
    const said = 'We found the. Pause. Of the issue before lunch.';
    const over = await heardBack(said, { line, waitMs: onsetIn(line) });
    expect(over.sent).toEqual([]);
    expect(over.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    const after = await heardBack(said, { line, waitMs: line.length * 100 });
    expect(after.sent.map(each => each.message)).toEqual(['(voice mode on) (voice) Pause']);
  });

  // Review 3397 round 3, both verdicts, and fresh pairs of the round (`tests/support/echo-pairs.ts`): every pair through the send
  // path, over the reply and in the tail just after its last sound. `undefined` sends the turn whole, '' drops it as an echo,
  // and any other text is what is sent; over the reply, a kept bare cut is the cut itself.
  const R3_ALL: readonly (readonly [string, string, string | undefined])[] = [
    ...[...R3_PERSON, ...FRESH_PERSON].map(([line, said]) => [line, said, undefined] as const),
    ...[...R3_CUT, ...FRESH_CUT].map(([line, said, kept]) => [line, said, kept] as const),
    ...[...R3_ECHO, ...FRESH_ECHO].map(([line, said]) => [line, said, ''] as const),
  ];
  const isCut = (kept: string | undefined): boolean =>
    kept !== undefined && /^(hold on|shut up|hang on|wait)$/iu.test(kept);
  test.each(R3_ALL)('over %p, %p (3397 r3)', async (line, said, message) => {
    const r = await heardBack(said, { line, waitMs: onsetIn(line) });
    // A turn that reads as unfinished ("…the chart in?") is held first (#3391); quiet then sends it.
    if (r.snapshot().last === undefined) await r.talk(4_000);
    const sent = sends(said, message);
    if (isCut(message)) {
      expect(r.sent).toEqual([]);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    } else if (sent === undefined) {
      expect(r.sent).toEqual([]);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo' });
    } else expect(r.sent.map(each => each.message)).toEqual([`(voice mode on) (voice) ${sent}`]);
  });
  test.each(R3_ALL)('just after %p, %p (3397 r3)', async (line, said, message) => {
    const r = await heardBack(said, { line, waitMs: line.length * 100 });
    await r.talk(4_000);
    const sent = sends(said, message);
    if (sent === undefined) {
      expect(r.sent).toEqual([]);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo' });
    } else expect(r.sent.map(each => each.message)).toEqual([`(voice mode on) (voice) ${sent}`]);
  });

  test.each([
    ['Stop.', 'stop_word'],
    ['Mm-hm.', 'backchannel'],
  ])('%p over the reply is still dropped as %s, not as an echo', async (said, code) => {
    const r = await heardBack(said);
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code });
  });
});

describe('mixed versions: `began` goes only to a device that declared the audio timeline (review 3361, 1)', () => {
  /** The snapshot as the PREVIOUS app reads it: strict, and without `began`, so a key it does not know is a protocol error (4400). */
  const PreviousSnapshot = StreamSnapshotSchema.omit({ began: true });
  const previousReads = (frame: Uint8Array): boolean => {
    const { packets: _packets, ...rest } = snapshotOf(frame);
    return PreviousSnapshot.safeParse(rest).success;
  };
  const dictate = { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'dictate' } as const;

  test('the previous app reads every snapshot of the turn it speaks, chat and dictation alike', async () => {
    // The check itself: the previous app does refuse a snapshot that carries `began`.
    expect(
      PreviousSnapshot.safeParse({ v: 2, state: 'hearing', nonce: 'aaaaaaaaaaaaaaaa', turn: 1, began: 3 }).success,
    ).toBe(false);
    for (const start of [chat, dictate]) {
      const r = await rig();
      r.start(start);
      await r.talk(600);
      await r.talk(1_200, { loud: true });
      expect(r.snapshots().some(snapshot => snapshot.state === 'hearing')).toBe(true);
      expect(r.snapshots().every(snapshot => snapshot.began === undefined)).toBe(true);
      expect(r.frames.every(previousReads)).toBe(true);
    }
  });

  test('the new app, which declares the timeline, is told in which unit the speech began', async () => {
    for (const start of [chat, dictate]) {
      const r = await rig();
      r.start({ ...start, timeline: 1 });
      await r.talk(600);
      await r.talk(1_200, { loud: true });
      const hearing = r.snapshots().find(snapshot => snapshot.state === 'hearing');
      // 15 quiet units, then speech: on the device's capture clock the speech began at unit 15 (the detector's span opens two
      // units early, as it does for every turn).
      expect(hearing?.began).toBe(13);
    }
  });
});

describe('voice mode on and off sends nothing; the first spoken turn carries the ON marker', () => {
  const speakThenPause = async (r: Rig): Promise<void> => {
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
  };
  const ON = '(voice mode on) (voice) ';

  test('REGRESSION: ON then OFF 12 s later, with a turn queued while starting, sends only that one message', async () => {
    const r = await rig({ engine: { transcribe: async () => said('please check the build') } });
    r.start(chat);
    await r.talk(400);
    // Starting alone sent nothing: no entry message, however long the stream stays open.
    expect(r.sent).toEqual([]);
    await r.talk(2_000, { loud: true });
    await r.talk(3_000);
    expect(r.sent).toHaveLength(1);
    await r.clock.advance(12_000);
    await r.talk(40, { control: 'end' });
    await settle();
    r.stream.close({ code: 1000 } as never);
    await r.clock.advance(60_000);
    await settle();
    // Exactly the person's one message: nothing on ON, nothing on OFF, and so nothing typed into the ferret's input.
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toStartWith(ON);
    expect(r.sent.some(each => each.sendId.startsWith('voice-on:') || each.sendId.startsWith('voice-off:'))).toBe(
      false,
    );
    expect(r.sent.some(each => each.message.startsWith('(voice mode off)'))).toBe(false);
  });

  test('starting and stopping alone never calls send, even when the link is lost', async () => {
    let calls = 0;
    const send: StreamParts['send'] = async () => {
      calls += 1;
      return { ok: true };
    };
    const stopped = await rig({ send });
    stopped.start(chat);
    await stopped.talk(400);
    await stopped.talk(40, { control: 'end' });
    await settle();
    const lost = await rig({ send });
    lost.start(chat);
    await lost.talk(400);
    lost.stream.close();
    await lost.clock.advance(120_000);
    await settle();
    expect(calls).toBe(0);
  });

  test('only the first spoken turn of a session carries the marker; a reconnect of the same session does not', async () => {
    const registry = new StreamRegistry();
    const first = await rig({ registry });
    first.start(chat);
    await first.talk(1_500);
    await first.talk(2_500, { loud: true });
    await first.talk(3_000);
    await first.talk(2_500, { loud: true });
    await first.talk(3_000);
    expect(first.sent.map(each => each.message.startsWith(ON))).toEqual([true, false]);
    expect(first.sent[1]?.message).toStartWith('(voice) ');
    first.stream.close();
    const again = await rig({ registry });
    again.start(chat);
    await speakThenPause(again);
    expect(again.sent).toHaveLength(1);
    expect(again.sent[0]?.message).toStartWith('(voice) ');
  });

  test('a new session carries the marker again', async () => {
    const registry = new StreamRegistry();
    const first = await rig({ registry });
    first.start(chat);
    await speakThenPause(first);
    first.stream.close();
    const next = await rig({ registry });
    next.start({ ...chat, session: 'vm-new-session' });
    await speakThenPause(next);
    expect(next.sent[0]?.message).toStartWith(ON);
  });

  test('a refused first turn does not mark the session: the next turn carries it', async () => {
    const registry = new StreamRegistry();
    let accept = false;
    const messages: string[] = [];
    const r = await rig({
      registry,
      send: async (_ferret, message) => {
        messages.push(message);
        return accept ? { ok: true } : { ok: false, code: 'send_refused' };
      },
    });
    r.start(chat);
    await speakThenPause(r);
    accept = true;
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(messages).toHaveLength(2);
    expect(messages.map(message => message.startsWith(ON))).toEqual([true, true]);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(messages.at(-1)?.startsWith(ON)).toBe(false);
  });

  test('a cut note comes first: [cut after: …] (voice mode on) (voice) words', async () => {
    const r = await rig();
    r.start(chat);
    await speakThenPause(r);
    expect(r.sent[0]?.message).toMatch(/^\(voice mode on\) \(voice\) /u);
    expect(formatSpokenTurn('check the build', '[cut after: "the build"]', true)).toBe(
      '[cut after: "the build"] (voice mode on) (voice) check the build',
    );
  });

  test('a client that names no session carries no marker', async () => {
    const noSession = await rig();
    noSession.start({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'chat', ferretId: 'fer-1' });
    await speakThenPause(noSession);
    expect(noSession.sent[0]?.message).toStartWith('(voice) ');
  });
});

describe('the voice stream: words that stop mid-sentence are held, then joined or sent', () => {
  /** The nth take the engine opens says the nth text (the last one repeats). */
  const takes = (texts: readonly string[]): NonNullable<NonNullable<Parameters<typeof rig>[0]>['engine']> => {
    let opened = 0;
    return {
      openTurn: async () => {
        const text = texts[Math.min(opened, texts.length - 1)] ?? '';
        opened += 1;
        return { push: async () => undefined, finish: async () => said(text), cancel: () => undefined };
      },
    };
  };
  const budget = ['our budget for dinner is', 'thirty dollars'] as const;
  /** The person says the first half, then is quiet for `pause` ms. */
  const firstHalf = async (r: Rig, pause: number): Promise<void> => {
    await r.talk(1_500);
    await r.talk(2_000, { loud: true });
    await r.talk(pause);
  };

  test('RED→GREEN: a pause past done but under hold, then the rest of the sentence, is ONE message', async () => {
    const r = await rig({ engine: takes(budget) });
    r.start(chat);
    await firstHalf(r, 1_500);
    expect(r.sent).toEqual([]);
    await r.talk(1_500, { loud: true });
    await r.talk(2_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toContain('our budget for dinner is thirty dollars');
    expect(r.sent[0]?.sendId).toBe('abc123:2');
  });

  test('RED→GREEN: unfinished words and then silence are sent once, at hold (3.0 s), not at done (0.6 s)', async () => {
    const r = await rig({ engine: takes(budget) });
    r.start(chat);
    await firstHalf(r, 2_200);
    expect(r.sent).toEqual([]);
    expect(r.snapshot().state).toBe('listening');
    await r.talk(1_800);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toEndWith('our budget for dinner is');
    expect(r.sent[0]?.sendId).toBe('abc123:1');
    await r.talk(4_000);
    expect(r.sent).toHaveLength(1);
  });

  test('a held turn and then Mute is sent at once', async () => {
    const r = await rig({ engine: takes(budget) });
    r.start(chat);
    await firstHalf(r, 1_200);
    expect(r.sent).toEqual([]);
    await r.talk(1_000, { control: 'muted' });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toEndWith('our budget for dinner is');
  });

  test('a held turn and then End is kept, not sent and not lost', async () => {
    const r = await rig({ engine: takes(budget) });
    r.start(chat);
    await firstHalf(r, 1_200);
    expect(r.sent).toEqual([]);
    await r.talk(40, { control: 'end' });
    await settle();
    expect(r.sent).toEqual([]);
    expect(r.registry.kept.peek('device:d1', 'fer-1', r.clock.nowMs())?.words).toBe('our budget for dinner is');
  });
});

describe('the voice stream: speech back before the hold ends is joined, and held words are never lost during the proof', () => {
  const budget = ['our budget for dinner is', 'thirty dollars'] as const;
  /** The nth take the engine opens says the nth text; `gate` (when given) holds the FIRST take's final decode until released. */
  const takes = (texts: readonly string[], gate?: { wait: Promise<void> }) => {
    let opened = 0;
    return {
      openTurn: async () => {
        const nth = opened;
        opened += 1;
        const text = texts[Math.min(nth, texts.length - 1)] ?? '';
        return {
          push: async () => undefined,
          finish: async () => {
            if (nth === 0 && gate !== undefined) await gate.wait;
            return said(text);
          },
          cancel: () => undefined,
        };
      },
    };
  };
  const gateOf = () => {
    let open: () => void = () => undefined;
    const wait = new Promise<void>(resolve => (open = resolve));
    return { wait, open };
  };
  const firstHalf = async (r: Rig, pause: number): Promise<void> => {
    await r.talk(1_500);
    await r.talk(2_000, { loud: true });
    await r.talk(pause);
  };
  const KEPT = 'our budget for dinner is';
  const JOINED = 'our budget for dinner is thirty dollars';
  const keptWords = (r: Rig): string | undefined => r.registry.kept.peek('device:d1', 'fer-1', r.clock.nowMs())?.words;

  test('RED→GREEN: speech that resumes just under the deadline (2.8 s) joins the held words: ONE send', async () => {
    const r = await rig({ engine: takes(budget) });
    r.start(chat);
    await firstHalf(r, 2_800);
    await r.talk(1_500, { loud: true });
    await r.talk(2_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toContain(JOINED);
  });

  test('RED→GREEN: a slow decode with speech already back at 1.5 s is ONE send, joined', async () => {
    const gate = gateOf();
    const r = await rig({ engine: takes(budget, gate) });
    r.start(chat);
    await firstHalf(r, 700); // the pause is heard: the first decode starts and is held
    await r.talk(800);
    await r.talk(1_000, { loud: true }); // speech back 1.5 s after the first half ended, while the decode is still out
    await r.talk(1_000); // now past the 3 s deadline
    gate.open();
    await r.talk(3_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toContain(JOINED);
  });

  test('RED→GREEN: speech that resumed during a slow decode and then Mute is ONE send, joined', async () => {
    const gate = gateOf();
    const r = await rig({ engine: takes(budget, gate) });
    r.start(chat);
    await firstHalf(r, 700);
    await r.talk(400, { loud: true });
    await r.talk(40, { control: 'muted' });
    gate.open();
    await r.talk(1_000, { control: 'muted' });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toContain(JOINED);
  });

  test('RED→GREEN: speech that starts one 40 ms unit before the 3 s deadline (2.96 s pause) is ONE send', async () => {
    const r = await rig({ engine: takes(budget) });
    r.start(chat);
    await firstHalf(r, 2_960);
    await r.talk(1_500, { loud: true });
    await r.talk(2_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toContain(JOINED);
  });

  test('RED→GREEN: a 2.8 s pause, a decode released after 480 ms of resumed speech and a slow scan is ONE send', async () => {
    const gate = gateOf();
    const lag = gateOf();
    let lagging = false;
    let lagged = false;
    const r = await rig({
      engine: {
        ...takes(budget, gate),
        detectSpeech: async samples => {
          const spans = fakeSpans(samples);
          if (lagging && !lagged && spans.length > 0) {
            lagged = true;
            await lag.wait; // the first scan that finds the resumed speech takes a second to answer
          }
          return spans;
        },
      },
    });
    r.start(chat);
    await firstHalf(r, 700); // the pause is heard: the first decode starts and is held
    await r.talk(2_100); // 2.8 s after the first half ended
    await r.talk(480, { loud: true });
    lagging = true;
    gate.open();
    await r.talk(1_500); // the scan that finds the speech answers a second and a half after it began
    expect(lagged).toBe(true);
    lag.open();
    await r.talk(3_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toContain(JOINED);
  });

  test('RED→GREEN: a 2.96 s pause, then the first scan of the resumed speech is held while 480 ms more arrives, is ONE send', async () => {
    const lag = gateOf();
    let lagging = false;
    let lagged = false;
    const r = await rig({
      engine: {
        ...takes(budget),
        detectSpeech: async samples => {
          const spans = fakeSpans(samples);
          // The first scan that holds a little resumed speech (under 256 ms: no span yet) is answered late.
          if (lagging && !lagged && spans.length === 0 && samples.some(sample => Math.abs(sample) * 32768 >= 1_000)) {
            lagged = true;
            await lag.wait;
          }
          return spans;
        },
      },
    });
    r.start(chat);
    await firstHalf(r, 2_960);
    lagging = true;
    await r.talk(160, { loud: true });
    await r.talk(480, { loud: true }); // buffers while that scan is out, past the end of the detection window
    expect(lagged).toBe(true);
    lag.open();
    await r.talk(1_000, { loud: true });
    await r.talk(2_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toContain(JOINED);
  });

  test('RED→GREEN: speech back at 1.5 s for 400 ms, then 2.4 s of Mute before the decode is released, is ONE send', async () => {
    const gate = gateOf();
    const r = await rig({ engine: takes(budget, gate) });
    r.start(chat);
    await firstHalf(r, 700);
    await r.talk(800);
    await r.talk(400, { loud: true });
    await r.talk(2_400, { control: 'muted' });
    gate.open();
    await r.talk(1_000, { control: 'muted' });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toContain(JOINED);
  });

  test('speech that begins well after the deadline is its own message', async () => {
    const r = await rig({ engine: takes(budget) });
    r.start(chat);
    await firstHalf(r, 4_200);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toEndWith(KEPT);
    await r.talk(1_500, { loud: true });
    await r.talk(2_000);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]?.message).toEndWith('thirty dollars');
  });

  describe('a close during the phone proof keeps the one transcript, once', () => {
    /** The hold runs out with a phone that no longer answers: the words are waiting for their proof. */
    const timedOut = async (): Promise<Rig> => {
      const r = await rig({ engine: takes(budget) });
      r.start(chat);
      await firstHalf(r, 1_000);
      await r.talk(2_400, { dead: true });
      expect(r.sent).toEqual([]);
      expect(keptWords(r)).toBeUndefined();
      return r;
    };
    /** The rest of the sentence arrives and the pause ends the turn with a phone that no longer answers. */
    const joined = async (): Promise<Rig> => {
      const r = await rig({ engine: takes(budget) });
      r.start(chat);
      await firstHalf(r, 1_000);
      await r.talk(1_000, { loud: true });
      await r.talk(1_000, { dead: true });
      expect(r.sent).toEqual([]);
      expect(keptWords(r)).toBeUndefined();
      return r;
    };

    test('timed-out words: an abrupt close keeps them', async () => {
      const r = await timedOut();
      r.stream.close({ code: 1006, reason: '' });
      await settle();
      expect(r.sent).toEqual([]);
      expect(keptWords(r)).toBe(KEPT);
    });

    test('timed-out words: End keeps them', async () => {
      const r = await timedOut();
      await r.talk(40, { control: 'end', dead: true });
      await settle();
      expect(r.sent).toEqual([]);
      expect(keptWords(r)).toBe(KEPT);
    });

    test('joined words: an abrupt close keeps them', async () => {
      const r = await joined();
      r.stream.close({ code: 1006, reason: '' });
      await settle();
      expect(r.sent).toEqual([]);
      expect(keptWords(r)).toBe(JOINED);
    });

    test('joined words: End keeps them', async () => {
      const r = await joined();
      await r.talk(40, { control: 'end', dead: true });
      await settle();
      expect(r.sent).toEqual([]);
      expect(keptWords(r)).toBe(JOINED);
    });

    test('a proof that fails keeps the words once, and a proof that succeeds keeps nothing', async () => {
      const r = await timedOut();
      await r.talk(7_000, { dead: true });
      expect(r.sent).toEqual([]);
      expect(r.snapshot().last).toMatchObject({ outcome: 'cancelled', code: 'phone_silent' });
      expect(keptWords(r)).toBe(KEPT);
      const sent = await rig({ engine: takes(budget) });
      sent.start(chat);
      await firstHalf(sent, 4_200);
      expect(sent.sent).toHaveLength(1);
      expect(keptWords(sent)).toBeUndefined();
    });
  });
});
