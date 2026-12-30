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
import { spansFromProbabilities, VAD_CHUNK } from '../../../daemon/lib/engine/spans.ts';
import { StreamRegistry } from '../../../daemon/lib/stream/registry.ts';
import { CaptureClock } from '../../../daemon/lib/stream/capture.ts';
import { SampleBuffer } from '../../../daemon/lib/stream/samples.ts';
import { keptRoutes } from '../../../daemon/lib/stream/kept.ts';
import { VoiceStream, type StreamParts } from '../../../daemon/lib/stream/session.ts';
import { fakeCodecs, uplink } from '../../support/daemon/stream-codec.ts';
import { encodeHushFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { nextTurn } from '../../support/turns.ts';
import { decodedOnce } from '../../support/daemon/decoded.ts';
import { waitingSocket } from '../../support/daemon/waiting-socket.ts';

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
  for (let round = 0; round < 6; round += 1) await nextTurn();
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
    buffered?: number | (() => number);
    /** The socket as the kernel's (`waiting-socket.ts`); `stuck`: nothing goes out any more. */
    socket?: 'queued' | 'stuck';
    codecs?: ReturnType<typeof fakeCodecs>;
    /** The machine's reply voice, for a stream that asks for it. */
    reply?: StreamParts['reply'];
    /** The keyword spotter of a playing reply. */
    spotter?: StreamParts['spotter'];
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
  const bufferedBytes = (): number =>
    typeof overrides.buffered === 'function' ? overrides.buffered() : (overrides.buffered ?? 0);
  const downstream: SocketDownstream =
    overrides.socket === undefined
      ? {
          send(frame) {
            frames.push(frame as Uint8Array);
            return (frame as Uint8Array).byteLength;
          },
          close(code, reason) {
            closes.push({ code, reason });
          },
          bufferedBytes,
        }
      : {
          ...waitingSocket(
            frame => void frames.push(frame),
            (code, reason) => void closes.push({ code, reason }),
            overrides.socket === 'stuck',
          ),
          ...(overrides.buffered === undefined ? {} : { bufferedBytes }),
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
    ...(overrides.spotter === undefined ? {} : { spotter: overrides.spotter }),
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
      claim: (ferret, session) => registry.claimAnnounced(ferret, session, clock.nowMs()),
      release: (ferret, session) => registry.releaseAnnounced(ferret, session),
    },
    onEnd: () => {
      ended += 1;
    },
    log: overrides.log ?? { info: () => undefined },
  });
  await stream.open();
  const snapshotsOf = decodedOnce(frames, snapshotOf);
  const snapshots = (): StreamSnapshot[] => [...snapshotsOf()];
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

  test.each([400, 30_000])(
    'a chat whose first unit is muted, unmuted after %d ms: the next sentence is heard whole and sent',
    async ms => {
      const r = await rig();
      r.start(chat);
      await r.talk(40, { control: 'muted' });
      await r.talk(ms);
      expect(r.snapshot()).toMatchObject({ state: 'muted', turn: 0 });
      await r.talk(40, { control: 'unmuted' });
      await r.talk(400);
      expect(r.snapshot().state).toBe('listening');
      await r.talk(3_000, { loud: true });
      await r.talk(4_000);
      expect(r.snapshot().last).toMatchObject({ turn: 1, outcome: 'sent' });
      expect(r.sent).toHaveLength(1);
      expect(r.closes).toEqual([]);
    },
  );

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
    expect(r.sent[0]).toMatchObject({ ferretId: 'fer-1', sendId: 'abc123-1' });
    expect(r.sent[0]?.sendId).toMatch(/^[a-z0-9_-]{1,128}$/u); // it names the file of a long message to a busy ferret
    expect(r.sent[0]?.message).toStartWith('(voice mode on) (voice) please check');
    expect(r.snapshot().last).toEqual({ turn: 1, outcome: 'sent', sendId: 'abc123-1' });
    await r.talk(2_000);
    expect(r.sent).toHaveLength(1);
  });

  test('RED→GREEN: voice mode with no style sends a finished turn after 0.5 s of quiet, and not before (V6)', async () => {
    const r = await rig();
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(400); // under the 0.5 s the Quick style waits
    expect(r.sent).toHaveLength(0);
    await r.talk(1_000); // the 0.5 s plus the detector's margin and the phone's proof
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
    expect(r.sent.map(item => item.sendId)).toEqual(['abc123-1', 'abc123-2']);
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
      expect(second.sent.map(item => item.sendId)).toEqual(['xyz789-1', 'xyz789-2']);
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

  test('words spoken in the first second are heard whole when the sound codec is only opened seconds later', async () => {
    const heardBy = async (waits: boolean) => {
      const codecs = fakeCodecs();
      const held = waits ? codecs.holdDecodes() : undefined;
      const r = await rig({ codecs });
      r.start(chat);
      await r.talk(200);
      await r.talk(1_000, { loud: true });
      await r.talk(3_800);
      if (waits) expect(r.transcribed).toEqual([]);
      held?.release();
      await settle();
      await r.talk(4_000);
      expect(r.closes).toEqual([]);
      expect(r.sent).toHaveLength(1);
      return { words: r.sent[0]?.message, samples: r.transcribed.at(-1) ?? 0 };
    };
    const late = await heardBy(true);
    const atOnce = await heardBy(false);
    expect(late.words).toBe(atOnce.words);
    // The second of voice is in both; where the pause behind it is cut depends on when it was looked at, to one step of the detector (32 ms).
    expect(late.samples).toBeGreaterThan(16_000);
    expect(Math.abs(late.samples - atOnce.samples)).toBeLessThan(512);
  });

  test('sound that waits for a codec that never comes is bounded: the stream ends with the sentence after more than two minutes', async () => {
    const codecs = fakeCodecs();
    codecs.holdDecodes();
    const r = await rig({ codecs });
    r.start(test_);
    await r.talk(120_000);
    expect(r.closes).toEqual([]);
    await r.talk(21_000);
    expect(r.snapshots().some(snapshot => snapshot.error?.code === 'codec_failed')).toBe(true);
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.failed);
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
    await r.talk(23_000); // the interim decode hangs (skipped after its own budget); the final one then hangs too and, after 20 s plus half the turn, the turn is lost, out loud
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
          throw new VoiceEngineError('no_memory', 'Voice needs about 1.7 GB and 0.6 GB is free for it.');
        },
      },
    });
    r.start(test_);
    await settle();
    expect(r.snapshot().error).toEqual({
      code: 'voice_no_memory',
      message: 'Voice needs about 1.7 GB and 0.6 GB is free for it.',
    });
    // A close of its own: the page does not open the stream again by itself.
    expect(r.closes).toEqual([STREAM_CLOSES.noRoom]);
  });

  test('a sentence that cannot be sent still ends the stream with a short one, and no error is left that nobody catches', async () => {
    const unhandled: unknown[] = [];
    const seen = (error: unknown): void => void unhandled.push(error);
    process.on('unhandledRejection', seen);
    try {
      const long = 'x'.repeat(211);
      const loading = await rig({
        engine: {
          detectSpeech: async () => {
            throw new VoiceEngineError('no_memory', long);
          },
        },
      });
      loading.start(test_);
      await settle();
      const open = await rig();
      open.start(test_);
      await settle();
      open.stream.madeRoom(long);
      await Bun.sleep(5);
      for (const r of [loading, open]) {
        expect(r.snapshot().error).toEqual({
          code: 'voice_no_memory',
          message: 'This machine does not have enough free memory to load speech right now.',
        });
        expect(r.closes).toEqual([STREAM_CLOSES.noRoom]);
      }
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', seen);
    }
  });

  test('an error nobody waits for ends this stream with a sentence, and never leaves an unhandled one', async () => {
    const unhandled: unknown[] = [];
    const seen = (error: unknown): void => void unhandled.push(error);
    process.on('unhandledRejection', seen);
    try {
      let broken = false;
      // The timer of the stream: the socket cannot even say what it holds.
      const r = await rig({
        buffered: () => {
          if (broken) throw new Error('the socket is gone');
          return 0;
        },
      });
      r.start(test_);
      await settle();
      broken = true;
      await r.clock.advance(400);
      await Bun.sleep(5);
      expect(r.snapshot().error?.code).toBe('engine_failed');
      expect(r.closes).toEqual([STREAM_CLOSES.failed]);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', seen);
    }
  });

  test('the close goes out when not one word can be sent, and when the stream cannot be put away in order', async () => {
    const mute = await rig();
    mute.start(test_);
    await settle();
    mute.frames.push = () => {
      throw new Error('the socket is gone');
    };
    mute.stream.madeRoom('Voice stopped so that your ferrets can go on.');
    expect(mute.closes).toEqual([STREAM_CLOSES.noRoom]);

    const said: string[] = [];
    const registry = new StreamRegistry();
    const untidy = await rig({
      registry,
      log: {
        info: message => {
          if (message === 'voice.stream.end') throw new Error('the log is full');
          said.push(message);
        },
      },
    });
    untidy.start(chat);
    await settle();
    untidy.stream.madeRoom('Voice stopped so that your ferrets can go on.');
    expect(untidy.closes).toEqual([STREAM_CLOSES.noRoom]);
    expect(said).toContain('voice.stream.unclosed');

    // A close that fails is called by a timer or by the socket: it is said in the log and goes nowhere else.
    said.length = 0;
    const shut = await rig({ log: { info: message => void said.push(message) } });
    shut.start(test_);
    await settle();
    shut.closes.push = () => {
      throw new Error('the socket is gone');
    };
    shut.stream.madeRoom('Voice stopped so that your ferrets can go on.');
    expect(said).toContain('voice.stream.unclosed');
    // Its ferret is free again: the next call gets it.
    const next = await rig({ registry });
    next.start(chat);
    await next.talk(200);
    expect(next.snapshot().error).toBeUndefined();
    expect(next.closes).toEqual([]);
  });

  test('the reason arrives: a close throws away what still waits in the socket, so it goes out behind it', async () => {
    const r = await rig({ socket: 'queued' });
    r.start(test_);
    await settle();
    await Bun.sleep(5);
    r.stream.madeRoom('Voice stopped so that your ferrets can go on.');
    expect(r.closes).toEqual([]);
    await Bun.sleep(10);
    expect(r.snapshot().error?.message).toBe('Voice stopped so that your ferrets can go on.');
    expect(r.closes).toEqual([STREAM_CLOSES.noRoom]);
  });

  test('a device that does not read any more is waited for one second, and a lost permission is not waited for at all', async () => {
    const stuck = await rig({ socket: 'stuck' });
    stuck.start(test_);
    await settle();
    stuck.stream.madeRoom('Voice stopped so that your ferrets can go on.');
    expect(stuck.closes).toEqual([]);
    await stuck.clock.advance(1_000);
    expect(stuck.closes).toEqual([STREAM_CLOSES.noRoom]);

    let allowed = true;
    const lost = await rig({ socket: 'stuck', mayChat: () => allowed });
    lost.start(chat);
    await settle();
    allowed = false;
    lost.stream.grantsChanged();
    expect(lost.closes).toEqual([STREAM_CLOSES.forbidden]);
  });

  test('a full socket does not swallow the reason', async () => {
    let buffered = 0;
    const r = await rig({ buffered: () => buffered });
    r.start(test_);
    await settle();
    buffered = 1_000_000;
    r.stream.madeRoom('Voice stopped so that your ferrets can go on.');
    expect(r.snapshot().error?.message).toBe('Voice stopped so that your ferrets can go on.');
    expect(r.closes).toEqual([STREAM_CLOSES.noRoom]);
  });

  test('voice that gives its memory back says why in the stream and ends it, once', async () => {
    const r = await rig();
    r.start(test_);
    await settle();
    r.stream.madeRoom('Voice stopped so that your ferrets can go on.');
    r.stream.madeRoom('again');
    expect(r.snapshot().error).toEqual({
      code: 'voice_no_memory',
      message: 'Voice stopped so that your ferrets can go on.',
    });
    expect(r.closes).toEqual([STREAM_CLOSES.noRoom]);
  });

  test('the reason of a refusal arrives: the close goes out behind it, never in its place', async () => {
    const r = await rig({ socket: 'queued', claimFerret: () => undefined });
    r.start(chat);
    await settle();
    expect(r.snapshot().error?.code).toBe('voice_busy');
    expect(r.closes).toEqual([STREAM_CLOSES.busy]);
  });

  test('a device that reads nothing any more is waited for one second, one that lost its permission not at all', async () => {
    const stuck = await rig({ socket: 'stuck', claimFerret: () => undefined });
    stuck.start(chat);
    await settle();
    expect(stuck.closes).toEqual([]);
    await stuck.clock.advance(1_000);
    expect(stuck.closes).toEqual([STREAM_CLOSES.busy]);

    const lost = await rig({ socket: 'stuck', mayChat: () => false });
    lost.start(chat);
    await settle();
    expect(lost.closes).toEqual([STREAM_CLOSES.forbidden]);
  });

  test('a socket that cannot say any more what still waits in it is closed at once', async () => {
    let ended = (): number => 0;
    const r = await rig({
      socket: 'queued',
      claimFerret: () => undefined,
      buffered: () => {
        if (ended() > 0) throw new Error('the socket is gone');
        return 0;
      },
    });
    ended = () => r.ended;
    r.start(chat);
    await settle();
    expect(r.closes).toEqual([STREAM_CLOSES.busy]);
  });

  test('a close that fails is said in the log and goes nowhere else: a timer or the socket called it', async () => {
    const said: string[] = [];
    const r = await rig({ claimFerret: () => undefined, log: { info: message => void said.push(message) } });
    r.closes.push = () => {
      throw new Error('the socket is gone');
    };
    r.start(chat);
    await settle();
    expect(said).toContain('voice.stream.unclosed');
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

  test('with no stall the bound is the slack: the 151st unit at once trips, and real-time cadence before it earns only what time passed', async () => {
    const r = await rig();
    r.start(test_);
    const unit = uplink('clean');
    for (let index = 0; index < 150; index += 1) r.stream.fromClient(unit);
    expect(r.closes).toEqual([]);
    r.stream.fromClient(unit);
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.tooFast);

    // 50 units at the real-time cadence earn 49 intervals: 49 + the 150 slack is 199 units in all, so 149 more at once pass and the 150th trips.
    const steady = await rig();
    steady.start(test_);
    for (let index = 0; index < 50; index += 1) {
      await steady.clock.advance(40);
      steady.stream.fromClient(unit);
    }
    for (let index = 0; index < 149; index += 1) steady.stream.fromClient(unit);
    expect(steady.closes).toEqual([]);
    steady.stream.fromClient(unit);
    expect(steady.closes.at(-1)).toEqual(STREAM_CLOSES.tooFast);
  });

  test('honest units bunched by a daemon stall do not trip the guard: the stall earns credit for what the phone really sent', async () => {
    const r = await rig();
    r.start(test_);
    const unit = uplink('clean');
    // One unit arrives, then this process is blocked for 4 s and reads the 100 units the phone sent meanwhile all at once.
    r.stream.fromClient(unit);
    await r.clock.advance(4_000);
    for (let index = 0; index < 100; index += 1) r.stream.fromClient(unit);
    expect(r.closes).toEqual([]);
    // After it, honest real-time units keep arriving without a close.
    for (let index = 0; index < 100; index += 1) {
      await r.clock.advance(40);
      r.stream.fromClient(unit);
    }
    expect(r.closes).toEqual([]);
  });

  test('the credit is a backlog, not an allowance: a sender at twice real time is closed within 10 s, however its stalls are shaped', async () => {
    const unit = uplink('clean');
    // Reviewer probe (PR 4015 round 1): a stall of 2.5 s (62 units missed) delivered as a burst of 125 units, over and over (twice real time). Every
    // gap earned credit that the burst's own base allowance never spent, so 6,000 of 6,000 units were accepted over two minutes.
    const cycle = await rig();
    cycle.start(test_);
    cycle.stream.fromClient(unit);
    let accepted = 0;
    let streamMs = 0;
    for (let round = 0; round < 48 && cycle.closes.length === 0; round += 1) {
      await cycle.clock.advance(2_500);
      streamMs += 2_500;
      for (let index = 0; index < 125 && cycle.closes.length === 0; index += 1) {
        cycle.stream.fromClient(unit);
        if (cycle.closes.length === 0) accepted += 1;
      }
    }
    expect(cycle.closes.at(-1)).toEqual(STREAM_CLOSES.tooFast);
    expect(streamMs).toBeLessThanOrEqual(10_000);
    expect(accepted).toBeLessThan(400);

    // The plain shape: a unit every 20 ms, with no stall at all, is also closed within 10 s.
    const plain = await rig();
    plain.start(test_);
    let sentFor = 0;
    for (; sentFor < 12_000 && plain.closes.length === 0; sentFor += 20) {
      await plain.clock.advance(20);
      plain.stream.fromClient(unit);
    }
    expect(plain.closes.at(-1)).toEqual(STREAM_CLOSES.tooFast);
    expect(sentFor).toBeLessThanOrEqual(10_000);
  });

  test('the rule is one line: units received never pass the units real time sent plus 6 s of slack (review 4015, rounds 2 and 6)', async () => {
    const unit = uplink('clean');
    // The reviewer's trickle: an honest 40 ms source delivered one packet per 440 ms, caught up at 7 s and again at 11.8 s. The longest
    // gap is 4.8 s and the source never got ahead of real time, so it is admitted for ever.
    const trickle = await rig();
    trickle.start(test_);
    // [when, how many units are delivered then]: one per 440 ms, then everything the phone has sent by then.
    const plan: [number, number][] = [];
    let delivered = 0;
    const at = (when: number, upTo: number): void => {
      plan.push([when, upTo - delivered]);
      delivered = upTo;
    };
    at(0, 1);
    for (let when = 440; when < 7_000; when += 440) at(when, delivered + 1);
    at(7_000, Math.floor(7_000 / 40) + 1);
    for (let when = 7_440; when < 11_800; when += 440) at(when, delivered + 1);
    at(11_800, Math.floor(11_800 / 40) + 1);
    let clock = 0;
    for (const [when, count] of plan) {
      await trickle.clock.advance(when - clock);
      clock = when;
      for (let index = 0; index < count; index += 1) trickle.stream.fromClient(unit);
    }
    expect(trickle.closes).toEqual([]);

    // A steady 1.2x source (a unit every 33.3 ms) runs out of slack in about 30 s; twice real time in about 6 s.
    for (const [every, within] of [
      [100 / 3, 35_000],
      [20, 7_000],
    ] as const) {
      const r = await rig();
      r.start(test_);
      let streamMs = 0;
      for (; streamMs < 120_000 && r.closes.length === 0; streamMs += every) {
        await r.clock.advance(every);
        r.stream.fromClient(unit);
      }
      expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.tooFast);
      expect(streamMs).toBeLessThanOrEqual(within);
    }
  });

  test('the pre-roll a barge-in releases is not counted against real time, however often (review 4015, round 3)', async () => {
    const r = await rig();
    r.start(test_);
    const live = uplink('clean');
    const released = uplink('clean', { preRoll: true });
    // Nine barge-ins, 20 s apart: real time, plus 15 kept units on top at each one. Unmarked, the ninth closed the call.
    for (let barge = 0; barge < 20; barge += 1) {
      for (let index = 0; index < 500; index += 1) {
        await r.clock.advance(40);
        r.stream.fromClient(live);
      }
      for (let index = 0; index < 15; index += 1) r.stream.fromClient(released);
    }
    expect(r.closes).toEqual([]);
  });

  test('a tunnel that delivers in bursts but averages real time is never closed (owner call 2026-12-20: 1008 twice in 3 min)', async () => {
    // The measured shape of the call: three stalls (2.4 s, 1.76 s, 0.32 s) each delivered as one burst, real-time units between
    // them. The whole run is exactly real time (the phone sent one unit per 40 ms), and the busiest window holds more than the base
    // allowance plus the largest single stall's credit, which closed the stream with 1008 before every measured gap counted.
    const r = await rig();
    r.start(test_);
    const unit = uplink('clean');
    const live = async (count: number): Promise<void> => {
      for (let index = 0; index < count; index += 1) {
        await r.clock.advance(40);
        r.stream.fromClient(unit);
      }
    };
    const burst = async (stallMs: number): Promise<void> => {
      await r.clock.advance(stallMs);
      for (let index = 0; index < Math.round(stallMs / 40); index += 1) r.stream.fromClient(unit);
    };
    await live(3);
    await burst(2_400);
    await live(7);
    await burst(1_760);
    await live(62);
    await burst(320);
    await live(60);
    expect(r.closes).toEqual([]);
  });

  test('a sender over real time across the window is still closed, whatever stalls it shows', async () => {
    const r = await rig();
    r.start(test_);
    const unit = uplink('clean');
    // Three times real time on average: 125 units in a second at an 8 ms cadence, then a 1 s stall (24 units) delivered at once, over
    // and over. The stalls' credit is capped at one window, so the allowance never passes 156 + 156 = 312 per 5 s (2.5x real time).
    for (let round = 0; round < 12 && r.closes.length === 0; round += 1) {
      for (let index = 0; index < 125 && r.closes.length === 0; index += 1) {
        await r.clock.advance(8);
        r.stream.fromClient(unit);
      }
      await r.clock.advance(1_000);
      for (let index = 0; index < 24 && r.closes.length === 0; index += 1) r.stream.fromClient(unit);
    }
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.tooFast);
  });

  test('a sender that is only a little over real time still trips, stall or not', async () => {
    const r = await rig();
    r.start(test_);
    const unit = uplink('clean');
    // A unit every 20 ms is 250 in 5 s against a limit of 156.
    for (let index = 0; index < 600 && r.closes.length === 0; index += 1) {
      await r.clock.advance(20);
      r.stream.fromClient(unit);
    }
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
      await r.talk(23_000); // a final decode is given up after 20 s plus half the turn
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

  test('a buffer fed in order has no gap however often its front is cut; a mute leaves one', () => {
    const buffer = new SampleBuffer();
    const unit = new Int16Array(640);
    let cutAt = 0;
    for (let index = 0; index < 5_000; index += 1) {
      buffer.append(unit, index);
      // Now and then the front is cut where a span ends (a multiple of 512 samples, or with a padding of 4800): offsets that are not whole units.
      if (index % 37 === 36) {
        cutAt = (index % 2 === 0 ? 512 : 512 * 3 + 4_800) % Math.max(1, buffer.length);
        buffer.dropBefore(cutAt);
      }
    }
    expect(buffer.lastGap()).toBeUndefined();
    buffer.append(unit, 5_010); // units 5000 to 5009 were muted
    expect(buffer.lastGap()).toBeDefined();
  });

  test('the hole where sound was dropped at the cap moves down with every cut and is forgotten once a cut passes it', () => {
    const buffer = new SampleBuffer();
    buffer.append(new Int16Array(10_000));
    expect(buffer.holeAt()).toBeUndefined();
    buffer.markHole();
    buffer.markHole(); // the first of several stays
    buffer.append(new Int16Array(3_000));
    expect(buffer.holeAt()).toBe(10_000);
    buffer.dropBefore(4_000);
    expect(buffer.holeAt()).toBe(6_000);
    buffer.clearHole();
    expect(buffer.holeAt()).toBeUndefined();
    buffer.markHole();
    buffer.dropBefore(buffer.length);
    expect(buffer.holeAt()).toBeUndefined();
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

  test('how far the phone has been heard: the end of its newest unit, never ahead of when it arrived', () => {
    const clock = new CaptureClock();
    expect(clock.through()).toBeUndefined();
    clock.arrive(1_040);
    expect(clock.through()).toBe(1_040);
    // The page dropped 1.5 s of sound: the next unit arrives late, and the heard sound stays behind the machine's clock.
    clock.arrive(2_580);
    expect(clock.through()).toBe(1_080);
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
    for (let at = 0; at < 160_000; at += 200) await r.talk(200, { loud: true });
    const held = (r.stream as unknown as { samples: SampleBuffer }).samples.length;
    expect(held).toBeLessThanOrEqual((120 + 20) * 16_000); // a whole turn plus the 20 s it may be behind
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
    expect(r.snapshot().last).toEqual({ turn: 1, outcome: 'sent', sendId: 'abc123-1' });
  });

  test('V-B38 RED→GREEN: a turn that does not finish in time is GIVEN UP, so the next turn is not made to wait behind it', async () => {
    let stuck = true;
    const live = streamingEngine({ finish: () => (stuck ? new Promise<void>(() => undefined) : Promise.resolve()) });
    const r = await rig({ engine: live.engine });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(23_000); // the final decode never answers: its budget (20 s plus half the turn) runs out and the turn is lost, out loud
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
  test('RED→GREEN: voice that comes back after 0.5 s outdates the early decode; the whole turn is decoded and sent once', async () => {
    const r = await rig();
    r.start(chat);
    await r.talk(1_500);
    await r.talk(1_500, { loud: true });
    await r.talk(400); // a short pause (under the 0.5 s that ends a turn)…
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
    expect(r.sent[0]).toMatchObject({ sendId: 'abc123-1' });
    expect(r.snapshot().last).toEqual({ turn: 1, outcome: 'sent', sendId: 'abc123-1' });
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

  /**
   * The speech engine on a machine with no native library (WebAssembly): the pause check and the live-words decode share ONE thread, so a
   * decode that is running holds the pause check back until it is done. The decode only answers the live words; the sound is all in the buffer.
   */
  const oneThread = (decodeMs: number) => {
    let thread: Promise<void> = Promise.resolve();
    let clock: { after: (delay: never, fn: () => void) => () => void } | undefined;
    const onThread = <T>(ms: number, work: () => T): Promise<T> => {
      const run = thread.then(async () => {
        if (ms > 0)
          await new Promise<void>(resolve => (clock as NonNullable<typeof clock>).after(ms as never, resolve));
        return work();
      });
      thread = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    };
    const engine: NonNullable<Parameters<typeof rig>[0]>['engine'] = {
      detectSpeech: async samples => onThread(0, () => fakeSpans(samples)),
      openTurn: async () => {
        let heard = 0;
        let words = '';
        return {
          // Best-effort live words: the decode is queued on the one thread and the caller does not wait for it.
          push: async samples => {
            heard += samples.length;
            const upTo = heard;
            void onThread(decodeMs, () => {
              words = WORDS.slice(0, Math.max(1, Math.min(WORDS.length, Math.floor(upTo / 8_000)))).join(' ');
            });
            return words === '' ? undefined : words;
          },
          finish: async () =>
            onThread(100, () => ({ text: 'please check the build', decodeMs: 100, realTimeFactor: 0.02 })),
          cancel: () => undefined,
        };
      },
    };
    return { engine, bind: (c: unknown) => (clock = c as NonNullable<typeof clock>) };
  };

  test('RED→GREEN: a live-words decode that holds the one engine thread for 3 s delays the send, it does not lose the turn', async () => {
    const shared = oneThread(3_000);
    const r = await rig({ engine: shared.engine });
    shared.bind(r.clock);
    r.start(chat);
    await r.talk(1_500);
    await r.talk(5_000, { loud: true }); // a live-words decode of the sound so far takes 3 s of the engine's one thread
    await r.talk(14_000); // the person stops: the pause check waits for the decode, then sees the whole turn
    expect(
      r.snapshots().some(item => item.last?.code === 'engine_behind' || item.error?.code === 'engine_behind'),
    ).toBe(false);
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().last).toMatchObject({ turn: 1, outcome: 'sent' });
  });

  test('a turn is lost only when the FINAL decode cannot finish within its own deadline', async () => {
    const { r } = await slowRig(30_000);
    r.start(test_);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(23_000);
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

describe('the keyword spotter never worsens what a person says over the reply', () => {
  const voice = (): NonNullable<StreamParts['reply']> => ({
    view: async () => ({ state: 'ready' }) as Awaited<ReturnType<NonNullable<StreamParts['reply']>['view']>>,
    warm: async () => undefined,
    speak: async text => ({ samples: new Float32Array(text.length * 1_600).fill(0.5), speakMs: 10 }),
  });
  const chatWithVoice = { ...chat, reply: 'machine' } as const;
  const say = (r: Rig, text: string): void => r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text }));
  const LONG =
    'This is a long reply that the machine is still speaking while the person says something over it, so it plays on.';
  const portFake = () => {
    const port = {
      hit: undefined as { keyword: string; agoS: number } | undefined,
      async feed() {
        const hit = port.hit;
        port.hit = undefined;
        return hit;
      },
      async reset() {},
      close() {},
    };
    return port;
  };
  const decoding = (text: string) => ({
    engine: { transcribe: async () => ({ text, decodeMs: 1, realTimeFactor: 0 }) },
  });
  /** The person speaks over the reply, the spotter hears `hit` a moment in, and the turn ends. */
  const overReply = async (text: string, hit: { keyword: string; agoS: number } | undefined): Promise<Rig> => {
    const port = portFake();
    const r = await rig({ ...decoding(text), reply: voice(), spotter: async () => port });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000);
    await r.talk(800, { loud: true });
    port.hit = hit;
    await r.talk(1_700, { loud: true });
    await r.talk(3_000);
    return r;
  };

  test('"I know, just use the other file." with a NO heard inside it is sent whole, as with no spotter', async () => {
    const r = await overReply('I know, just use the other file.', { keyword: 'NO', agoS: 0.1 });
    expect(r.sent.map(item => item.message)).toEqual(['(voice mode on) (voice) I know, just use the other file.']);
  });

  test('"Use the other file." with a STOP heard inside it is still delivered as the sentence', async () => {
    const r = await overReply('Use the other file.', { keyword: 'STOP', agoS: 0.1 });
    expect(r.sent.map(item => item.message)).toEqual(['(voice mode on) (voice) Use the other file.']);
  });

  test('a turn the recogniser wrote nothing for, over the reply, is still the cut when the spotter heard a stop in it, sent once as the stop and wait', async () => {
    const r = await overReply('.', { keyword: 'STOP', agoS: 0.1 });
    expect(r.sent.map(item => item.sendId)).toEqual(['abc123-stop-1']); // the page cut nothing: the machine sends the stop itself (StopAlone)
    expect(r.sent[0]?.message).toContain('[cut after: nothing] [interrupted: the person stopped you');
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
  });

  test('punctuation over the reply with a NO heard in it sends nothing, as with no spotter (a keyword is never a message)', async () => {
    const r = await overReply('.', { keyword: 'NO', agoS: 0.1 });
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'no_words' });
  });

  test('a keyword that began past the turn’s own speech while it is still open cuts nothing: no_words, as with no spotter', async () => {
    const port = portFake();
    // The speech detector hears the first 0.8 s of the person and then nothing, though the sound goes on (a short span).
    let detecting = true;
    const r = await rig({
      ...decoding('.'),
      engine: {
        ...decoding('.').engine,
        detectSpeech: async samples => (detecting ? fakeSpans(samples) : []),
      },
      reply: voice(),
      spotter: async () => port,
    });
    // A long pause style (1.5 s) keeps the turn open past the margin, so the keyword resolves while it is still 'hearing'.
    r.start({ ...chatWithVoice, style: 'thinker' });
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000);
    await r.talk(800, { loud: true });
    detecting = false;
    // Sound the detector did not call speech, the turn still open (under the pause that ends it): the keyword begins well past the
    // 0.3 s margin after the last speech.
    await r.talk(520, { loud: true });
    port.hit = { keyword: 'STOP', agoS: 0.1 };
    await r.talk(120, { loud: true });
    expect(r.snapshot().state).toBe('hearing');
    expect(r.snapshots().some(snapshot => snapshot.words?.text.includes('Stop') === true)).toBe(false);
    await r.talk(3_000);
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'no_words' });
  });

  test('a late hit for the audio of a turn that failed (engine_behind) is not a new bare stop: no cut, the failure stays', async () => {
    const hits: Array<(hit: { keyword: string; agoS: number } | undefined) => void> = [];
    let defer = false;
    const port = {
      async feed() {
        if (!defer) return undefined;
        defer = false;
        return await new Promise<{ keyword: string; agoS: number } | undefined>(resolve => hits.push(resolve));
      },
      async reset() {},
      close() {},
    };
    const r = await rig({
      engine: {
        openTurn: async () => {
          throw new TurnUnavailable('Another voice chat is still being turned into words.');
        },
      },
      reply: voice(),
      spotter: async () => port,
    });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    await r.talk(2_500);
    defer = true;
    await r.talk(400, { loud: true });
    await r.talk(1_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'failed', code: 'engine_behind' });
    expect(hits).toHaveLength(1);
    hits[0]?.({ keyword: 'WAIT', agoS: 0.1 });
    await r.talk(200);
    expect(r.snapshot().last).toMatchObject({ outcome: 'failed', code: 'engine_behind' });
    expect(r.snapshots().some(snapshot => snapshot.last?.code === 'stop_word')).toBe(false);
    expect(r.snapshots().some(snapshot => snapshot.words?.text.toLowerCase().includes('wait') === true)).toBe(false);
    expect(r.sent).toEqual([]);
  });

  test('a turn that began BEFORE the reply and has no words stays no_words: a later hit is not its', async () => {
    const port = portFake();
    const r = await rig({ ...decoding('.'), reply: voice(), spotter: async () => port });
    r.start(chatWithVoice);
    await r.talk(600);
    await r.talk(800, { loud: true });
    say(r, LONG);
    await r.talk(800, { loud: true });
    port.hit = { keyword: 'STOP', agoS: 0.1 };
    await r.talk(1_200, { loud: true });
    await r.talk(3_000);
    expect(r.sent).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'no_words' });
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
  /** {@link talkThenPause}, but it stops the moment the turn's drop shows: a page's cut on it arrives within a round trip of it, not seconds later. */
  const talkUntilDropped = async (r: Rig): Promise<void> => {
    await r.talk(2_500, { loud: true });
    for (let at = 0; at < 3_000 && r.snapshot().last?.outcome !== 'dropped'; at += 40) await r.talk(40);
  };
  /** A bare stop the page never cut for: the machine sends the stop and wait itself, once, after its short bound. */
  const expectStopAndWait = async (r: Rig, already = 0): Promise<void> => {
    await r.talk(3_000);
    expect(r.sent).toHaveLength(already + 1);
    const message = r.sent[already]?.message ?? '';
    expect(message).toContain('[interrupted: the person stopped you and said nothing else.');
    expect(message).not.toContain('(voice');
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

  test.each(['Stop.', 'wait', 'Hold on.', 'Stop it.'])(
    'a bare %p over a playing reply is the cut itself: dropped, never sent as words; the page cut nothing, so the stop and wait goes once after the bound',
    async said => {
      const r = await rig({ ...decoding(said), reply: voice() });
      r.start(chatWithVoice);
      await r.talk(600);
      say(r, LONG);
      await r.talk(1_000);
      await talkUntilDropped(r);
      expect(r.sent).toEqual([]);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
      await expectStopAndWait(r);
    },
  );

  test.each(['Stop.', 'wait', 'Hold on.', 'Stop it.'])(
    'a bare %p dropped over the reply still gives the page its FINAL words: the page cuts on them, never on a lucky interim',
    async said => {
      const r = await rig({ ...decoding(said), reply: voice() });
      r.start(chatWithVoice);
      await r.talk(600);
      say(r, LONG);
      await r.talk(1_000);
      await talkThenPause(r);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
      const finals = r.snapshots().filter(snapshot => snapshot.words?.final === true);
      expect(finals.at(-1)?.words).toMatchObject({ turn: r.snapshot().last?.turn, text: said, final: true });
    },
  );

  test.each(['Stop.', 'Stop, uh.', 'Uh, stop.', 'Okay, stop.', 'Stop it.'])(
    'a bare stop (%p) over a playing reply: the cut goes to the ferret once, as plain words to stop and wait, with no (voice) turn',
    async said => {
      const r = await rig({ ...decoding(said), reply: voice() });
      r.start(chatWithVoice);
      await r.talk(600);
      say(r, LONG);
      await r.talk(1_000);
      await r.talk(600, { loud: true }); // the person starts to speak over the reply...
      r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 })); // ...and the phone cuts it on the stop word
      await talkThenPause(r);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
      await r.talk(6_000);
      expect(r.sent).toHaveLength(1);
      const message = r.sent[0]?.message ?? '';
      expect(message).toContain('[cut after: "');
      expect(message).toContain(
        '[interrupted: the person stopped you and said nothing else. They said stop on purpose and want you to wait',
      );
      expect(message).toContain('wait for them to speak');
      expect(message).not.toContain('(voice)');
    },
  );

  test('a bare "Stop." the page cuts on only AFTER the drop (its final words) still tells the ferret to stop and wait, and the drop is logged', async () => {
    const logs: { message: string; fields?: Record<string, string | number | boolean> }[] = [];
    const log = {
      info: (message: string, fields?: Record<string, string | number | boolean>) => logs.push({ message, fields }),
    };
    const r = await rig({ ...decoding('Stop.'), reply: voice(), log });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000);
    await talkUntilDropped(r);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    expect(logs.find(each => each.message === 'voice.stream.dropped')?.fields).toMatchObject({ code: 'stop_word' });
    // The page cut on the final "Stop." it was just sent, and its hush names that turn.
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, r.snapshot().last?.turn));
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
    const message = r.sent[0]?.message ?? '';
    expect(message).toContain('[cut after: "');
    expect(message).toContain('[interrupted: the person stopped you and said nothing else.');
    expect(message).not.toContain('(voice)');
  });

  test('a bare "Stop." the page cuts on LATE (3 s after the drop, after the machine sent the stop) makes exactly one stop and wait in total', async () => {
    const r = await rig({ ...decoding('Stop.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000);
    await talkUntilDropped(r);
    const stopTurn = r.snapshot().last?.turn;
    await r.talk(3_000); // the machine's bound has passed: it sent the stop and wait itself
    expect(r.sent.filter(each => each.message.includes('[interrupted:'))).toHaveLength(1);
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, stopTurn)); // the page's cut arrives only now, naming that turn
    await r.talk(10_000);
    expect(r.sent.filter(each => each.message.includes('[interrupted:'))).toHaveLength(1);
  });

  test('a bare "stop" the page never cut on goes as the stop and wait itself, and tells a later tap-cut nothing about waiting', async () => {
    let said = 'Stop.';
    const r = await rig({
      engine: { transcribe: async () => ({ text: said, decodeMs: 1, realTimeFactor: 0 }) },
      reply: voice(),
    });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000);
    await talkUntilDropped(r); // dropped as a bare stop; the page did not cut
    await expectStopAndWait(r); // so the machine sent the stop and wait itself
    said = 'Mm-hm.';
    await talkThenPause(r); // the person speaks again (a backchannel, dropped)
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 })); // then a tap cuts the reply
    await r.talk(6_000);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]?.message).toMatch(/^\[cut after: "[^"]*"\]$/u);
  });

  test(`a bare "Stop." the page never cut on, then a tap with NO turn between: the plain cut note goes, then the stop and wait still follows once`, async () => {
    const r = await rig({ ...decoding('Stop.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, 'Stop. That is what the build printed before it hung on the last step of the run.');
    await r.talk(1_000);
    await talkUntilDropped(r); // the reply's "Stop." comes back through the microphone: dropped, and the page did not cut on it
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 })); // a tap cuts the reply: its hush names no turn
    await expectStopAndWait(r, 1);
    expect(r.sent[0]?.message).toMatch(/^\[cut after: "[^"]*"\]$/u);
  });

  test('a hush naming a turn that was not dropped as a bare stop is a plain cut too', async () => {
    const r = await rig({ ...decoding('Mm-hm.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000);
    await talkThenPause(r);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped' });
    expect(r.snapshot().last?.code).not.toBe('stop_word');
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, r.snapshot().last?.turn));
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toMatch(/^\[cut after: "[^"]*"\]$/u);
  });

  test('a cut with no spoken stop (the mute, a tap) over a playing reply sends the plain cut note only: no stop, wait or start-no-work', async () => {
    const r = await rig({ ...decoding('.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000);
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }));
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
    const message = r.sent[0]?.message ?? '';
    expect(message).toMatch(/^\[cut after: "[^"]*"\]$/u);
    expect(message).not.toContain('interrupted');
  });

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

  /** The person talks; on their words the page's speech wins stops the ferret's work (a person's hush, nothing playing); they pause. */
  const talkStoppingWork = async (r: Rig): Promise<void> => {
    await r.talk(1_000, { loud: true });
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 0 }));
    await r.talk(1_500, { loud: true });
    await r.talk(3_000);
  };

  test.each(['Stop.', 'Stop stop!', 'wait', 'Stop, er.'])(
    'a bare %p with nothing playing that the page stopped the work on goes as the instruction to stop and wait, never as "(voice) Stop."',
    async said => {
      const r = await rig({ ...decoding(said), reply: voice() });
      r.start(chatWithVoice);
      await r.talk(600);
      await talkStoppingWork(r);
      await r.talk(6_000); // "Stop, er." sounds unfinished: it is held, then goes once the hold expires
      expect(r.sent).toHaveLength(1);
      const message = r.sent[0]?.message ?? '';
      expect(
        message.startsWith('[cut after: nothing] [interrupted: the person stopped you and said nothing else.'),
      ).toBe(true);
      expect(message).toContain('wait for them to speak');
      // The work stop came to the ferret as a cut-short tool call: the note says it was the person, never a tool guard.
      expect(message).toContain('a tool call cut short just now was them, not a tool guard or an error');
      expect(message).toContain('run no more tools');
      expect(message).not.toContain('(voice');
      expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    },
  );

  test.each(['Cancel.', 'Okay, cancel.', 'Pause.', 'Yes, wait.'])(
    'a bare %p once the reply played out, with nothing stopped by the page (an answer), is sent as their words',
    async said => {
      const r = await rig({ ...decoding(said), reply: voice() });
      r.start(chatWithVoice);
      await r.talk(600);
      say(r, 'Should I cancel the order?');
      await r.talk(12_000);
      await talkThenPause(r);
      await r.talk(6_000);
      expect(r.sent).toHaveLength(1);
      expect(r.sent[0]?.message).toBe(`(voice mode on) (voice) ${said}`);
    },
  );

  test.each([
    ['the reply already played out', true],
    ['no reply at all', false],
  ] as const)(
    '"Stop it." with %s is the person\'s words as always: sent as (voice) text, not the cut',
    async (_label, withReply) => {
      const r = await rig({ ...decoding('Stop it.'), reply: voice() });
      r.start(chatWithVoice);
      await r.talk(600);
      if (withReply) {
        say(r, 'Should I cancel the order?');
        await r.talk(12_000);
      }
      await talkThenPause(r);
      await r.talk(6_000);
      expect(r.sent).toHaveLength(1);
      expect(r.sent[0]?.message).toBe('(voice mode on) (voice) Stop it.');
      expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    },
  );

  test.each(['Stop.', 'Stop!', 'Stop, er.', 'Okay, stop.'])(
    'a bare %p with the reply already over and no hush from the page still goes as stop and wait, never as "(voice) Stop."',
    async said => {
      const r = await rig({ ...decoding(said), reply: voice() });
      r.start(chatWithVoice);
      await r.talk(600);
      say(r, 'Should I cancel the order?');
      await r.talk(12_000);
      await talkThenPause(r);
      await r.talk(6_000);
      expect(r.sent).toHaveLength(1);
      const message = r.sent[0]?.message ?? '';
      expect(
        message.startsWith('[cut after: nothing] [interrupted: the person stopped you and said nothing else.'),
      ).toBe(true);
      expect(message).toContain('stop every background watcher, monitor, timer or loop you started');
      expect(message).not.toContain('(voice');
      expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    },
  );

  test('a bare "Stop." with no reply at all (the ferret idle, a timer running) goes as stop and wait', async () => {
    const r = await rig({ ...decoding('Stop.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    await talkThenPause(r);
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
    const message = r.sent[0]?.message ?? '';
    expect(message.startsWith('[cut after: nothing] [interrupted: the person stopped you and said nothing else.')).toBe(
      true,
    );
    expect(message).not.toContain('(voice');
  });

  /** A spotter port that answers `hit` once, on the next unit it hears. */
  const spotterPort = () => {
    const port = {
      hit: undefined as { keyword: string; agoS: number } | undefined,
      async feed() {
        const hit = port.hit;
        port.hit = undefined;
        return hit;
      },
      async reset() {},
      close() {},
    };
    return port;
  };
  /**
   * A reply is cut by the page (its note waits), then the person says "Stop." inside the spotter's tail. `hear`: the spotter hears
   * that word too, and the speech detector opens its own turn on the same audio. `plain`: the reply plays out uncut instead (no note).
   */
  const stopInTail = async (hear: boolean, plain = false): Promise<Rig> => {
    const port = spotterPort();
    const r = await rig({ ...decoding('Stop.'), reply: voice(), spotter: async () => port });
    r.start(chatWithVoice);
    await r.talk(600);
    if (plain) {
      say(r, 'Should I cancel the order?');
      await r.talk(2_800);
    } else {
      say(r, LONG);
      await r.talk(1_500);
      r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }));
      await r.talk(200);
    }
    if (hear) port.hit = { keyword: 'STOP', agoS: 0.1 };
    await talkThenPause(r);
    await r.talk(6_000);
    return r;
  };
  const stopAndWaits = (r: Rig): string[] =>
    r.sent.map(item => item.message).filter(message => message.includes('[interrupted: the person stopped you'));

  test.each([
    { hear: false, plain: false },
    { hear: true, plain: false },
    { hear: false, plain: true },
    { hear: true, plain: true },
  ])('a spoken idle "Stop." is ONE stop and wait, spotter heard it or not (%o)', async ({ hear, plain }) => {
    const r = await stopInTail(hear, plain);
    expect(stopAndWaits(r)).toHaveLength(1);
    expect(r.sent.some(item => item.message.includes('(voice'))).toBe(false);
  });

  test('a second, separately spoken "Stop." later is its own stop and wait, with the spotter on', async () => {
    const r = await stopInTail(true);
    expect(stopAndWaits(r)).toHaveLength(1);
    await r.talk(600);
    await talkThenPause(r);
    await r.talk(6_000);
    expect(stopAndWaits(r)).toHaveLength(2);
  });

  test('a sentence with "stop" in it, said with the ferret idle, is an ordinary message', async () => {
    const r = await rig({ ...decoding('Stop the build and tell me why.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    await talkThenPause(r);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toBe('(voice mode on) (voice) Stop the build and tell me why.');
  });

  test('a bare "Stop." that is the voice of a reply that never said stop, in its echo tail, is the person stopping the ferret', async () => {
    const r = await rig({ ...decoding('Stop.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, 'Timer set.');
    await r.talk(400);
    await talkThenPause(r);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message ?? '').toContain('[interrupted: the person stopped you and said nothing else.');
  });

  test('the reply\'s own "Stop." coming back in its tail, which the page did not act on (echo), is never a stop and wait', async () => {
    const r = await rig({ ...decoding('Stop.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, 'Stop.');
    // The line is 0.5 s of sound: the echo starts as it ends, inside the machine's echo tail but not over the reply.
    await r.talk(400);
    await talkThenPause(r);
    expect(r.sent).toHaveLength(1);
    const message = r.sent[0]?.message ?? '';
    expect(message).not.toContain('[interrupted:');
    expect(message).not.toContain('[cut after:');
  });

  /** Turn 1: the page's speech wins stops the work on the person's voice (a hush), but the turn decodes to punctuation (no words). */
  const hushInDroppedTurn = async (): Promise<{ r: Rig; decode: (said: string) => void }> => {
    let text = '.';
    const r = await rig({
      engine: { transcribe: async () => ({ text, decodeMs: 1, realTimeFactor: 0 }) },
      reply: voice(),
    });
    r.start(chatWithVoice);
    await r.talk(600);
    await talkStoppingWork(r);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'no_words' });
    return { r, decode: said => (text = said) };
  };

  test('a hush in a turn that was dropped does not make a later idle "Cancel." answer a stop and wait (review 3472 r2, 1)', async () => {
    const { r, decode } = await hushInDroppedTurn();
    decode('Cancel.');
    say(r, 'Should I cancel the order?');
    await r.talk(12_000);
    await talkThenPause(r);
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toBe('(voice mode on) (voice) Cancel.');
  });

  test('a hush in a turn that was dropped does not make a later echo of the reply\'s own "Stop." a stop and wait (review 3472 r2, 1)', async () => {
    const { r, decode } = await hushInDroppedTurn();
    decode('Stop.');
    say(r, 'Stop.');
    await r.talk(400);
    await talkThenPause(r);
    expect(r.sent).toHaveLength(1);
    const message = r.sent[0]?.message ?? '';
    expect(message).not.toContain('[interrupted:');
    expect(message).not.toContain('[cut after:');
  });

  test('a final-only "Stop, er." over a playing reply reaches the page as final words, and the cut it names tells the ferret to stop and wait', async () => {
    const r = await rig({ ...decoding('Stop, er.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    await r.talk(1_000); // no interim words: the page has nothing to cut on until the final ones arrive
    await talkUntilDropped(r);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    const finals = r.snapshots().filter(snapshot => snapshot.words?.final === true);
    expect(finals.at(-1)?.words).toMatchObject({ turn: r.snapshot().last?.turn, text: 'Stop, er.', final: true });
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, r.snapshot().last?.turn));
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
    const message = r.sent[0]?.message ?? '';
    expect(message).toContain('[cut after: "');
    expect(message).toContain('[interrupted: the person stopped you and said nothing else.');
    expect(message).not.toContain('(voice)');
  });

  test('the voice-mode announcement is not spent on a bare stop: the next words still carry it', async () => {
    let text = 'Stop.';
    const r = await rig({
      engine: { transcribe: async () => ({ text, decodeMs: 1, realTimeFactor: 0 }) },
      reply: voice(),
    });
    r.start(chatWithVoice);
    await r.talk(600);
    await talkStoppingWork(r);
    text = 'Carry on with the second file';
    await talkThenPause(r);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]?.message).toBe('(voice mode on) (voice) Carry on with the second file');
  });

  test('a bare "Stop." the phone cut the reply on, whose onset the machine did not place over the reply, still goes as stop and wait', async () => {
    const r = await rig({ ...decoding('Stop.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, LONG);
    // The person starts at once: inside the first sound's margin, so the machine does not count the onset as over the reply...
    await r.talk(600, { loud: true });
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 4_000 })); // ...but the phone heard the stop word and cut the reply
    await talkThenPause(r);
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
    const message = r.sent[0]?.message ?? '';
    expect(message).toMatch(/^\[cut after: [^\]]*\] \[interrupted: the person stopped you and said nothing else\./u);
    expect(message).not.toContain('(voice');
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

  // The newer matcher (`splitEcho`) is log-only: it counts, never decides. The exact-word drop above is the only one.
  const checkedLog = async (said: string, line: string) => {
    const logged: { message: string; fields?: Record<string, unknown> }[] = [];
    const r = await rig({
      ...decoding(said),
      reply: voice(),
      log: { info: (message, fields) => void logged.push({ message, fields }) },
    });
    r.start(chatWithVoice);
    await r.talk(600);
    say(r, line);
    await r.talk(1_000);
    await talkThenPause(r);
    return { r, checked: logged.filter(entry => entry.message === 'voice.stream.echo_checked'), logged };
  };

  test('the log-only matcher counts a turn it would have trimmed, sends it whole, and logs no word', async () => {
    const said = 'Live all all along the Pacific coast of North America. No, Mario, use the staging database.';
    const line =
      'Sea otters live all along the Pacific coast of North America and they depend on dense fur to keep warm.';
    const { r, checked, logged } = await checkedLog(said, line);
    expect(checked).toHaveLength(1);
    expect(checked[0]?.fields).toMatchObject({ verdict: 'mixed', acted: false });
    expect(Number(checked[0]?.fields?.wouldDrop)).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).not.toContain('Mario');
    expect(JSON.stringify(logged)).not.toContain('staging');
    expect(JSON.stringify(logged)).not.toContain('otters');
    expect(r.sent.map(each => each.message)).toEqual([`(voice mode on) (voice) ${said}`]);
  });

  test('a real correction the matcher would have dropped is counted, and what the exact-word drop does is as before', async () => {
    // Only the exact-word drop decides: this turn is not a run of the reply's words, so it is sent whole.
    const said = 'Set the alert threshold to less than 20 percent for the morning run';
    const { r, checked } = await checkedLog(
      said,
      'Set the alert threshold to more than 20 percent for the morning run.',
    );
    expect(checked).toHaveLength(1);
    expect(checked[0]?.fields).toMatchObject({ acted: false });
    expect(r.sent.map(each => each.message)).toEqual([`(voice mode on) (voice) ${said}`]);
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

  test('a near-miss of a name over the reply is a correction and is sent', async () => {
    const said = 'Send the invite to Mario';
    const r = await heardBack(said, { line: 'Send the invite to Maria, then check your calendar.' });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toBe(`(voice mode on) (voice) ${said}`);
  });

  test.each([
    ['Stop.', 'stop_word'],
    ['Mm-hm.', 'backchannel'],
  ])('%p over the reply is still dropped as %s, not as an echo', async (said, code) => {
    const r = await heardBack(said);
    // A bare stop the page never cut on still reaches the ferret, once, as the stop and wait; a backchannel does not.
    expect(r.sent.map(each => each.message.includes('[interrupted:'))).toEqual(code === 'stop_word' ? [true] : []);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code });
  });

  test.each(['S.', 'T.', 's s'])(
    'a lone one-letter fragment (%p) over the reply is dropped as a fragment, never sent',
    async said => {
      const logged: { message: string; fields?: Record<string, unknown> }[] = [];
      const r = await rig({
        ...decoding(said),
        reply: voice(),
        log: { info: (message, fields) => void logged.push({ message, fields }) },
      });
      r.start(chatWithVoice);
      await r.talk(600);
      say(r, ECHO_LINE);
      await r.talk(1_000);
      await talkThenPause(r);
      expect(r.sent.filter(each => each.message.includes('(voice)'))).toEqual([]);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'fragment' });
      // The log carries the reason and counts, never the words.
      expect(logged.some(each => each.message === 'voice.stream.fragment_dropped')).toBe(true);
      expect(JSON.stringify(logged)).not.toContain(said);
    },
  );

  test('"S." in the echo window after the reply ended is sent as the base does', async () => {
    const r = await heardBack('S.', { waitMs: ECHO_LINE.length * 100 - 1_000 + 1_000 });
    expect(r.sent.filter(each => each.message.includes('(voice)')).map(each => each.message)).toEqual([
      '(voice mode on) (voice) S.',
    ]);
  });

  test.each(['Я.', 'A.'])('a real one-letter word (%p) over the reply is sent as the base does', async said => {
    const r = await heardBack(said);
    await r.talk(10_000); // a lone "A." reads as unfinished, so it waits out the hold before it is sent
    expect(r.sent.filter(each => each.message.includes('(voice)')).map(each => each.message)).toEqual([
      `(voice mode on) (voice) ${said}`,
    ]);
  });

  test('the very same "S." when no reply is playing is sent as always', async () => {
    const r = await rig({ ...decoding('S.'), reply: voice() });
    r.start(chatWithVoice);
    await r.talk(1_000);
    await talkThenPause(r);
    expect(r.sent.filter(each => each.message.includes('(voice)')).map(each => each.message)).toEqual([
      '(voice mode on) (voice) S.',
    ]);
  });

  test('a real one-word answer over the reply is handled as before: "No." is sent, "Okay." and "Stop." are dropped as they were', async () => {
    const no = await heardBack('No.');
    expect(no.sent.filter(each => each.message.includes('(voice)'))).toHaveLength(1);
    const okay = await heardBack('Okay.');
    expect(okay.sent).toEqual([]);
    expect(okay.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'backchannel' });
    const stop = await heardBack('Stop.');
    expect(stop.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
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
  const speakThenPause = async (r: Rig, phone: { dead?: boolean } = {}): Promise<void> => {
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000, phone);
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

  test('one open stream that stays quiet past the registry lease and then speaks again does not carry the marker again', async () => {
    const registry = new StreamRegistry();
    const r = await rig({ registry });
    r.start(chat);
    await speakThenPause(r);
    expect(r.sent.map(each => each.message.startsWith(ON))).toEqual([true]);
    // 3,601 s of silence on the same socket, the phone echoing every nonce: past the registry's one-hour lease.
    for (let second = 0; second < 3_601; second += 1) {
      await r.clock.advance(1_000);
      const latest = r.frames.at(-1);
      r.stream.fromClient(uplink('clean', { loud: false, control: 'none', echo: latest && snapshotOf(latest).nonce }));
    }
    await settle();
    expect(r.closes).toEqual([]);
    await speakThenPause(r);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]?.message).toStartWith('(voice) ');
    expect(r.sent[1]?.message.startsWith(ON)).toBe(false);
  }, 60_000);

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

  test('a reconnect while the first turn is still unacknowledged does not carry the marker a second time', async () => {
    const registry = new StreamRegistry();
    const messages: string[] = [];
    let acknowledge: (() => void) | undefined;
    const slow = await rig({
      registry,
      send: async (_ferret, message) => {
        messages.push(message);
        await new Promise<void>(resolve => (acknowledge = resolve));
        return { ok: true };
      },
    });
    slow.start(chat);
    await speakThenPause(slow);
    expect(messages).toHaveLength(1);
    slow.stream.close();
    const again = await rig({
      registry,
      send: async (_ferret, message) => {
        messages.push(message);
        return { ok: true };
      },
    });
    again.start(chat);
    await speakThenPause(again);
    acknowledge?.();
    await settle();
    expect(messages.map(message => message.startsWith(ON))).toEqual([true, false]);
  });

  test('a refused first turn gives the marker back even when a reconnect has taken a turn meanwhile', async () => {
    const registry = new StreamRegistry();
    const messages: string[] = [];
    let refuse: (() => void) | undefined;
    const slow = await rig({
      registry,
      send: async (_ferret, message) => {
        messages.push(message);
        await new Promise<void>(resolve => (refuse = resolve));
        return { ok: false, code: 'send_refused' };
      },
    });
    slow.start(chat);
    await speakThenPause(slow);
    slow.stream.close();
    refuse?.();
    await settle();
    const again = await rig({ registry });
    again.start(chat);
    await speakThenPause(again);
    expect(again.sent[0]?.message).toStartWith(ON);
  });

  test('a first spoken turn recovered through Send carries the marker, and the next live turn does not', async () => {
    const registry = new StreamRegistry();
    const first = await rig({ registry });
    first.start(chat);
    await speakThenPause(first, { dead: true });
    expect(first.sent).toEqual([]);
    const entry = registry.kept.peek('device:d1', 'fer-1', first.clock.nowMs());
    expect(entry?.session).toBe('vm-test-session');
    first.stream.close();
    const sent: string[] = [];
    const routes = keptRoutes({
      registry,
      clock: first.clock,
      send: () => async (_ferret, message) => {
        sent.push(message);
        return { ok: true };
      },
      resolveFerret: async reference => reference,
      mayChat: () => true,
      deviceOf: () => 'device:d1',
      recordSent: () => undefined,
      log: { info: () => undefined },
    });
    const body = JSON.stringify({ ferretId: 'fer-1', streamId: entry?.streamId });
    const call = { params: new Map([['turn', String(entry?.turn)]]), request: { text: async () => body } };
    await routes['POST /v1/voice/kept/:turn/send'](call as never);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toStartWith(ON);
    const live = await rig({ registry });
    live.start(chat);
    await speakThenPause(live);
    expect(live.sent[0]?.message).toStartWith('(voice) ');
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
    expect(r.sent[0]?.sendId).toBe('abc123-2');
  });

  test('RED→GREEN: unfinished words and then silence are sent once, at hold (3.0 s), not at done (0.5 s)', async () => {
    const r = await rig({ engine: takes(budget) });
    r.start(chat);
    await firstHalf(r, 2_200);
    expect(r.sent).toEqual([]);
    expect(r.snapshot().state).toBe('listening');
    await r.talk(1_800);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toEndWith('our budget for dinner is');
    expect(r.sent[0]?.sendId).toBe('abc123-1');
    await r.talk(4_000);
    expect(r.sent).toHaveLength(1);
  });

  /** The page dropped `ms` of sound (a busy phone): every later unit is placed that much early on the capture clock. */
  const fallBehind = async (r: Rig, ms: number): Promise<void> => {
    await r.talk(1_000);
    await r.clock.advance(ms);
  };

  test('RED→GREEN: a phone that fell behind still gets the whole hold: a 2 s pause, then the rest, is ONE message', async () => {
    const r = await rig({ engine: takes(budget) });
    r.start(chat);
    await fallBehind(r, 1_500);
    await firstHalf(r, 2_000);
    expect(r.sent).toEqual([]);
    await r.talk(1_500, { loud: true });
    await r.talk(2_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toContain('our budget for dinner is thirty dollars');
  });

  test('a phone that fell behind has its held words sent at the hold of its own sound, never sooner', async () => {
    const r = await rig({ engine: takes(budget) });
    r.start(chat);
    await fallBehind(r, 1_500);
    await firstHalf(r, 2_800);
    expect(r.sent).toEqual([]);
    await r.talk(1_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toEndWith('our budget for dinner is');
  });

  test('RED→GREEN: a phone whose sound only trickles in (one unit every 0.8 s) has its held words sent on the machine’s clock', async () => {
    const r = await rig({ engine: takes(budget) });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_000, { loud: true });
    const spokeMs = r.clock.nowMs();
    await r.talk(1_200);
    // A live connection that falls ever further behind: each unit advances the phone's sound by only 40 ms.
    while (r.sent.length === 0 && r.clock.nowMs() - spokeMs < 30_000) {
      await r.clock.advance(760);
      await r.talk(40);
    }
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toEndWith('our budget for dinner is');
    // Base sends these words 4.4 s after the voice ends (45 s without the machine's bound); the bound allows 0.4 s more, then the
    // proof waits for the next unit to echo a fresh nonce (one 0.8 s trickle gap).
    expect(r.clock.nowMs() - spokeMs).toBeLessThanOrEqual(4_400 + 400 + 800);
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

describe('the voice stream: a finished sentence sends soon after the last word', () => {
  type Afterable = { after: (ms: never, fn: () => void) => unknown };
  /** An engine whose final flush takes `finishMs` on the stream clock (an engine that is slow to finalise its words). */
  const slowFinish = (finishMs: number, text: string, holder: { clock?: Afterable }) => ({
    openTurn: async () => ({
      push: async () => text,
      finish: async () => {
        await new Promise<void>(resolve => void holder.clock?.after(finishMs as never, resolve));
        return { text, decodeMs: finishMs, realTimeFactor: 0 };
      },
      cancel: () => undefined,
    }),
  });

  /** Milliseconds from the last word heard to the send, on the stream clock (null: not sent within 6 s). */
  const sentAfter = async (finishMs: number, text: string): Promise<number | null> => {
    const holder: { clock?: Afterable } = {};
    const r = await rig({ engine: slowFinish(finishMs, text, holder) });
    holder.clock = r.clock;
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    const lastWord = r.clock.nowMs();
    for (let at = 0; at < 6_000; at += 40) {
      await r.talk(40);
      if (r.sent.length > 0) return r.clock.nowMs() - lastWord;
    }
    return null;
  };

  // Before: 1160 / 1760 / 2160 / 2360 ms for a flush of 0 / 600 / 1000 / 1300 ms; after: 960 / 1560 / 1960 / 2160 (the proof wanted the
  // SECOND nonce after the pause, a whole tick more than the first).
  test('a finished sentence is sent within a pause, a flush and one nonce round of the last word', async () => {
    for (const finishMs of [0, 600, 1_000, 1_300]) {
      const after = await sentAfter(finishMs, 'please check the build');
      expect(after).not.toBeNull();
      // 0.6 s of quiet and the detector's margin (about 0.72 s), then the flush, then the next nonce's round trip (up to 0.25 s).
      expect(after as number).toBeLessThanOrEqual(1_000 + finishMs);
    }
  });

  test('with no flush wait a finished sentence is sent within 1.0 s of the last word', async () => {
    expect(await sentAfter(0, 'please check the build')).toBeLessThanOrEqual(1_000);
  });

  test('unfinished words still hold for up to 3 s, then go', async () => {
    const after = await sentAfter(0, 'our budget for dinner is');
    expect(after).toBeGreaterThan(2_900);
    expect(after).toBeLessThanOrEqual(3_900);
  });
});

describe('the voice stream: the final words of a finished turn go out at once', () => {
  type Afterable = { after: (ms: never, fn: () => void) => unknown };
  /** An engine that counts its flushes and says when each ran (on the stream clock). */
  const counting = (finishMs: number, text: string, holder: { clock?: Afterable; now?: () => number }) => {
    const finishedAt: number[] = [];
    return {
      finishedAt,
      engine: {
        openTurn: async () => ({
          push: async () => text,
          finish: async () => {
            finishedAt.push(holder.now?.() ?? 0);
            if (finishMs > 0) await new Promise<void>(resolve => void holder.clock?.after(finishMs as never, resolve));
            return { text, decodeMs: finishMs, realTimeFactor: 0 };
          },
          cancel: () => undefined,
        }),
      },
    };
  };
  const PHASES = [0, 40, 80, 120, 160]; // where in a 200 ms tick the last word falls

  /** Runs one turn whose voice ends `phase` ms into a tick: when the flush ran, and when the words were sent, from the last word. */
  const oneTurn = async (phase: number, finishMs = 0, text = 'please check the build') => {
    const holder: { clock?: Afterable; now?: () => number } = {};
    const probe = counting(finishMs, text, holder);
    const r = await rig({ engine: probe.engine });
    holder.clock = r.clock;
    holder.now = () => r.clock.nowMs();
    r.start(chat);
    await r.talk(1_500 + phase);
    await r.talk(2_500, { loud: true });
    const lastWord = r.clock.nowMs();
    let sentAt: number | null = null;
    for (let at = 0; at < 6_000 && sentAt === null; at += 40) {
      await r.talk(40);
      if (r.sent.length > 0) sentAt = r.clock.nowMs() - lastWord;
    }
    return { r, flushAt: probe.finishedAt.map(at => at - lastWord), sentAt, flushes: probe.finishedAt.length };
  };

  test('with no flush wait the mean last word to send is under 800 ms', async () => {
    const times: number[] = [];
    for (const phase of PHASES) times.push((await oneTurn(phase)).sentAt as number);
    const mean = times.reduce((sum, ms) => sum + ms, 0) / times.length;
    expect(mean).toBeLessThanOrEqual(800);
  });

  test('voice that comes back before the pause has passed is joined: one decode, one send', async () => {
    const holder: { clock?: Afterable; now?: () => number } = {};
    const probe = counting(0, 'please check the build', holder);
    const r = await rig({ engine: probe.engine });
    holder.clock = r.clock;
    holder.now = () => r.clock.nowMs();
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_000, { loud: true });
    await r.talk(300); // the harness's detector ends a voice about 0.2 s early, so 0.3 s here is 0.5 s of quiet to the rule
    await r.talk(2_000, { loud: true });
    await r.talk(3_000);
    expect(probe.finishedAt).toHaveLength(1);
    expect(r.sent).toHaveLength(1);
  });

  test('the final words leave at once, with no reply sound, and the reply packet rate is unchanged across the turn end', async () => {
    const voice: NonNullable<StreamParts['reply']> = {
      view: async () => ({ state: 'ready' }) as Awaited<ReturnType<NonNullable<StreamParts['reply']>['view']>>,
      warm: async () => undefined,
      speak: async text => ({ samples: new Float32Array(text.length * 1_600).fill(0.5), speakMs: 10 }),
    };
    const r = await rig({
      engine: { transcribe: async () => ({ text: 'please check the build', decodeMs: 1, realTimeFactor: 0 }) },
      reply: voice,
    });
    r.start({ ...chat, reply: 'machine' });
    await r.talk(600);
    r.stream.fromClient(
      encodeSpeakFrame({ t: 'speak', id: 0, text: 'x'.repeat(300) }), // 30 s of sound: playing through the whole turn
    );
    await r.talk(1_000);
    await r.talk(2_500, { loud: true });
    const timeline: { at: number; packets: number; final: boolean; sent: boolean }[] = [];
    let seen = r.frames.length;
    for (let at = 0; at < 3_000; at += 40) {
      await r.talk(40);
      for (const frame of r.frames.slice(seen)) {
        const unit = decodeDownlinkUnit('clean', frame);
        timeline.push({
          at: r.clock.nowMs(),
          packets: unit.packets.length,
          final: unit.snapshot.words?.final === true,
          sent: unit.snapshot.last?.outcome === 'sent',
        });
      }
      seen = r.frames.length;
    }
    const finalUnit = timeline.find(unit => unit.final);
    expect(finalUnit).toBeDefined();
    const sentUnit = timeline.find(unit => unit.sent);
    expect(sentUnit).toBeDefined();
    // The extra units that carry the final words and then the sent outcome have no sound; every tick still carries one tick (5 packets), one tick apart: no double speed.
    const sounding = timeline.filter(unit => unit.packets > 0);
    const silent = timeline.filter(unit => unit.packets === 0);
    expect(silent).toEqual([finalUnit, sentUnit] as (typeof timeline)[number][]);
    for (const [index, unit] of sounding.entries()) {
      expect(unit.packets).toBe(5);
      if (index > 0) expect(unit.at - (sounding[index - 1] as (typeof timeline)[number]).at).toBe(200);
    }
  });

  test('a stream that ends during the decode sends no unit after the end', async () => {
    const holder: { clock?: Afterable; now?: () => number } = {};
    const probe = counting(1_000, 'please check the build', holder);
    const r = await rig({ engine: probe.engine });
    holder.clock = r.clock;
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(800); // the pause has passed and the flush is under way
    r.stream.close({ code: 1000 } as never);
    const frames = r.frames.length;
    await r.talk(2_000);
    expect(r.frames.length).toBe(frames);
    expect(r.sent).toEqual([]);
  });

  test('the sent log line carries the turn-end timings as whole numbers', async () => {
    const lines: { message: string; fields?: Record<string, string | number | boolean> }[] = [];
    const r = await rig({
      engine: { transcribe: async () => ({ text: 'please check the build', decodeMs: 1, realTimeFactor: 0 }) },
      log: { info: (message, fields) => void lines.push({ message, ...(fields === undefined ? {} : { fields }) }) },
    });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    const sentLine = lines.find(line => line.message === 'voice.stream.sent');
    expect(sentLine).toBeDefined();
    for (const key of ['pauseLagMs', 'behindMs', 'flushMs', 'proofMs', 'sendMs']) {
      const value = sentLine?.fields?.[key];
      expect(Number.isInteger(value)).toBe(true);
    }
  });

  test('RED→GREEN: sound the phone never sent is behindMs, not pause lag: the pause is read on the phone’s own clock', async () => {
    const lines: { message: string; fields?: Record<string, string | number | boolean> }[] = [];
    const r = await rig({
      engine: { transcribe: async () => ({ text: 'please check the build', decodeMs: 1, realTimeFactor: 0 }) },
      log: { info: (message, fields) => void lines.push({ message, ...(fields === undefined ? {} : { fields }) }) },
    });
    r.start(chat);
    await r.talk(1_000);
    await r.clock.advance(1_500); // the page dropped 1.5 s of sound
    await r.talk(500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    const fields = lines.find(line => line.message === 'voice.stream.sent')?.fields;
    // The quick pause (0.5 s) and at most one tick (0.2 s) and one unit past it; the lost 1.5 s is all in behindMs.
    expect(fields?.pauseLagMs as number).toBeGreaterThanOrEqual(500);
    expect(fields?.pauseLagMs as number).toBeLessThanOrEqual(800);
    expect(fields?.behindMs as number).toBeGreaterThanOrEqual(1_500);
  });

  test('the sent log line carries how long the send itself took, and never the words', async () => {
    const lines: { message: string; fields?: Record<string, string | number | boolean> }[] = [];
    const holder: { clock?: Rig['clock'] } = {};
    const r = await rig({
      engine: { transcribe: async () => ({ text: 'please check the build', decodeMs: 1, realTimeFactor: 0 }) },
      log: { info: (message, fields) => void lines.push({ message, ...(fields === undefined ? {} : { fields }) }) },
      send: async () => {
        await holder.clock?.advance(1_200);
        return { ok: true };
      },
    });
    holder.clock = r.clock;
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    const sentLine = lines.find(line => line.message === 'voice.stream.sent');
    expect(Number.isInteger(sentLine?.fields?.sendMs)).toBe(true);
    expect(sentLine?.fields?.sendMs as number).toBeGreaterThanOrEqual(1_200);
    expect(JSON.stringify(lines)).not.toContain('check the build');
  });
});

describe('the voice stream: speech that resumes after a pause is never split sooner than the tick would have split it', () => {
  /** The number of messages one phrase, a pause of `pause` ms, and resumed speech send (the lead-in sets where in a 200 ms tick the phrase falls). */
  const messages = async (leadIn: number, pause: number): Promise<number> => {
    const r = await rig({
      engine: { transcribe: async () => ({ text: 'please check the build', decodeMs: 1, realTimeFactor: 0 }) },
    });
    r.start(chat);
    await r.talk(leadIn);
    await r.talk(2_500, { loud: true });
    await r.talk(pause);
    await r.talk(2_000, { loud: true });
    await r.talk(3_000);
    return r.sent.length;
  };

  /**
   * Where the resumed voice is seen by the tick that ends the pause, so ONE message goes: the detector reports a new voice only
   * after 256 ms of it, so whether a pause is over at a tick is decided by that tick alone. Measured with Quick at 0.5 s
   * (pause ms -> the phases of the 200 ms tick, in the lead-in's 0 / 40 / 80 / 120 / 160 ms, that send one message).
   */
  const ONE: Record<number, readonly number[]> = {
    300: [0, 40, 80, 160],
    310: [0, 40, 80, 160],
    320: [0, 40, 80, 160],
    330: [0, 40, 160],
    340: [0, 40, 160],
    350: [0, 40, 160],
    360: [0, 40, 160],
    370: [0, 160],
    380: [0, 160],
    390: [0, 160],
    400: [0, 160],
    410: [160],
    420: [160],
    430: [160],
    440: [160],
  };

  test('pauses of 300 to 490 ms at every tick phase: one message wherever the tick-bound rule sent one, and never more where it sent two', async () => {
    for (let pause = 300; pause <= 490; pause += 10) {
      for (const phase of [0, 40, 80, 120, 160]) {
        const one = ONE[pause]?.includes(phase) === true;
        expect([pause, phase, await messages(1_500 + phase, pause)]).toEqual([pause, phase, one ? 1 : 2]);
      }
    }
  }, 120_000);

  test('a 1,580 ms lead-in, a 2,500 ms phrase, a 320 ms pause and then more speech is ONE message', async () => {
    expect(await messages(1_580, 320)).toBe(1);
  });
});

describe('the voice stream: a finished turn whose final words overload the connection keeps them', () => {
  test('a backlog past 64 KiB inside the final flush closes the stream and keeps the words for a retry', async () => {
    let backlog = 0;
    const r = await rig({
      buffered: () => backlog,
      engine: {
        openTurn: async () => ({
          push: async () => 'please check the build',
          finish: async () => {
            backlog = 70_000; // the phone stopped draining while the last words were being decoded
            return { text: 'please check the build', decodeMs: 1, realTimeFactor: 0 };
          },
          cancel: () => undefined,
        }),
      },
    });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(2_500, { loud: true });
    await r.talk(3_000);
    expect(r.closes.at(-1)).toEqual(STREAM_CLOSES.overloaded);
    expect(r.sent).toHaveLength(0);
    expect(r.registry.kept.peek('device:d1', 'fer-1', r.clock.nowMs())).toMatchObject({
      streamId: 'abc123',
      state: 'kept',
    });
  });
});

describe('the voice stream: the time from the last word to the send is the pause plus a fixed budget (Quick, 0.5 s)', () => {
  const PHASES = [0, 40, 80, 120, 160]; // where in a 200 ms tick the last word falls
  /** The pause, one 200 ms tick (the pause is read on a tick), and 100 ms for the detector's edge and the phone's one-unit echo. */
  const BUDGET_MS = 500 + 200 + 100;

  /**
   * One finished sentence: a lead-in of `1,500 + phase` ms, 2.5 s of voice, then quiet, on an engine whose decodes cost nothing.
   * Returns, from the last loud unit: when the ferret was sent the words, and when the page first read the `sent` outcome.
   */
  const timeline = async (phase: number) => {
    const marks: { sent?: number; shown?: number } = {};
    let now = () => 0;
    const r = await rig({
      engine: {
        openTurn: async () => ({
          push: async () => 'please check the build',
          finish: async () => ({ text: 'please check the build', decodeMs: 0, realTimeFactor: 0 }),
          cancel: () => undefined,
        }),
      },
      send: async () => {
        marks.sent = now();
        return { ok: true };
      },
    });
    now = () => r.clock.nowMs();
    r.start(chat);
    await r.talk(1_500 + phase);
    await r.talk(2_500, { loud: true });
    const lastWord = r.clock.nowMs();
    for (let at = 0; at < 4_000 && marks.shown === undefined; at += 40) {
      const seen = r.frames.length;
      await r.talk(40);
      if (r.frames.slice(seen).some(frame => snapshotOf(frame).last?.outcome === 'sent')) marks.shown = now();
    }
    return { sent: (marks.sent ?? Infinity) - lastWord, shown: (marks.shown ?? Infinity) - lastWord };
  };

  // Before: the ferret had the words at 640-800 ms, but the page read `sent` only on the NEXT tick, at 800-960 ms.
  test('RED→GREEN: the page reads `sent` as soon as the ferret has the words, not a tick later', async () => {
    for (const phase of PHASES) {
      const { sent, shown } = await timeline(phase);
      // The pause is never read before it has passed: a mid-sentence pause still waits (the 0.5 s, then the tick).
      expect([phase, sent >= 500]).toEqual([phase, true]);
      expect([phase, shown <= BUDGET_MS]).toEqual([phase, true]);
      expect([phase, shown]).toEqual([phase, sent]);
    }
  });

  // Before: every pass of an open turn scanned the last 4 s (the 3 s HOLD plus 1 s), where the 0.5 s pause plus 1 s is all it reads;
  // the scan is on the decision's path, and Silero's cost grows with it (measured: 4 s ≈ 70 ms, 1.6 s ≈ 35 ms on a loaded box).
  test('RED→GREEN: the pause check scans the pause and one second before it, not the hold', async () => {
    const holder: { phase?: () => string } = {};
    const hearing: number[] = [];
    const r = await rig({
      engine: {
        detectSpeech: async samples => {
          if (holder.phase?.() === 'hearing') hearing.push(samples.length);
          return fakeSpans(samples);
        },
      },
    });
    holder.phase = () => (r.stream as unknown as { phase: string }).phase;
    r.start(chat);
    await r.talk(1_500);
    await r.talk(4_000, { loud: true });
    await r.talk(2_000);
    expect(r.sent).toHaveLength(1);
    expect(hearing.length).toBeGreaterThan(10);
    expect(Math.max(...hearing)).toBeLessThanOrEqual(1.5 * 16_000);
  });

  // The gap: a pass held 1.8 s (inside BEHIND, 2 s) must not leave the stretch it never scanned out of the next one, or a short last
  // word said while it was held is lost. The pause check reaches back to the last point scanned.
  test('RED→GREEN: a scan held 1.8 s, with one short word said during the hold, is ONE send that includes the word', async () => {
    const hold = { armed: false, release: () => undefined as void, wait: undefined as Promise<void> | undefined };
    const holder: { phase?: () => string } = {};
    const r = await rig({
      engine: {
        detectSpeech: async samples => {
          const spans = fakeSpans(samples);
          if (hold.armed && holder.phase?.() === 'hearing') {
            hold.armed = false;
            hold.wait = new Promise<void>(resolve => {
              hold.release = resolve;
            });
            await hold.wait;
          }
          return spans;
        },
      },
    });
    holder.phase = () => (r.stream as unknown as { phase: string }).phase;
    r.start(chat);
    await r.talk(1_500);
    await r.talk(1_500, { loud: true }); // the phrase
    hold.armed = true;
    await r.talk(240); // the quiet: the next pass of the open turn is held
    await r.talk(80); // quiet inside the hold
    await r.talk(320, { loud: true }); // one short word, said while the pass is held
    await r.talk(1_360); // quiet, to 1.8 s of phone time held
    hold.release();
    await r.talk(4_000);
    expect(r.sent).toHaveLength(1);
    expect(r.transcribed.at(-1)).toBeGreaterThanOrEqual(44_000);
  });
});

// ─── ECHO SHIFT: "near the reply" is read from the page's own `heard` marks, so sound the phone lost while the reply played
// cannot move it. The same answer, said the same time after the reply ends, ends the same way whatever was lost. ──────────────
describe('near the reply, from the page’s own marks (a device on the audio timeline)', () => {
  const LINE = 'Shall I repaint the small shed in dark green, or would you rather keep the plain grey boards?';
  const ANSWER = 'Keep the plain grey boards.';
  const machine = (): NonNullable<StreamParts['reply']> => ({
    view: async () => ({ state: 'ready' }) as Awaited<ReturnType<NonNullable<StreamParts['reply']>['view']>>,
    warm: async () => undefined,
    speak: async text => ({ samples: new Float32Array(text.length * 1_600).fill(0.5), speakMs: 10 }),
  });
  /** The person says ANSWER `gapMs` after the reply's last heard unit; the phone lost `lostMs` of sound while it played. */
  const ended = async (gapMs: number, lostMs: number, timeline = true) => {
    const r = await rig({
      engine: { transcribe: async () => ({ text: ANSWER, decodeMs: 1, realTimeFactor: 0 }) },
      reply: machine(),
    });
    r.start({ ...chat, reply: 'machine', ...(timeline ? { timeline: 1 } : {}) });
    await r.talk(600);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LINE }));
    await r.talk(2_000, { heard: true });
    for (let at = 0; at < lostMs; at += 40) await r.clock.advance(40); // the clock runs, the phone makes no unit
    await r.talk(LINE.length * 100 - 2_000 - lostMs, { heard: true });
    await r.talk(gapMs);
    await r.talk(1_500, { loud: true });
    await r.talk(3_000);
    return r.snapshot().last;
  };
  const GAPS = [500, 1_000, 1_500, 2_500, 3_500, 4_500] as const;

  test.each(GAPS)('after %i ms, every amount of lost sound gives the same end', async gap => {
    const ends = [];
    for (const lost of [0, 1_000, 2_000, 3_000]) {
      const last = await ended(gap, lost);
      ends.push(`${last?.outcome}${last?.code === undefined ? '' : ` ${last.code}`}`);
    }
    expect(ends).toEqual(Array(4).fill(gap <= 1_500 ? 'dropped echo' : 'sent'));
  });

  test('a device with no timeline keeps today’s way: the daemon’s own projection', async () => {
    const last = await ended(500, 0, false);
    expect(last).toMatchObject({ outcome: 'dropped', code: 'echo' });
  });
});

/**
 * A LATE TURN IS SENT LATE, WHOLE, AND SAID OUT LOUD.
 *
 * The speech engine on a machine with no native library (WebAssembly) has ONE thread: a live-words decode that is running holds the
 * pause check back. The sound is all in the buffer; only the check is late. So the turn is sent late, never lost, and never sent
 * without its beginning. Every number here is the engine's decode time against the sound's own length ("ratio").
 */
describe('the voice stream: a late turn (one engine thread shared by the pause check and the decode)', () => {
  type Clock = { after: (delay: never, fn: () => void) => () => void };
  /** The engine's one thread: a decode of `share(ms of sound, nth decode)` ms of the stream's clock holds the pause check back too. */
  const lane = async (
    share: (soundMs: number, nth: number) => number,
    record: object = chat,
    options: { onDecode?: (soundMs: number, nth: number) => Promise<void> | undefined } = {},
  ) => {
    let clock: Clock | undefined;
    let tail: Promise<unknown> = Promise.resolve();
    let nth = 0;
    const onThread = async <T>(ms: number, value: () => T): Promise<T> => {
      const run = tail.then(async () => {
        if (ms > 0) await new Promise<void>(resolve => (clock as Clock).after(ms as never, resolve));
        return value();
      });
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return await run;
    };
    const r = await rig({
      engine: {
        detectSpeech: async samples => await onThread(0, () => fakeSpans(samples)),
        transcribe: async samples => {
          nth += 1;
          const soundMs = Math.round(samples.length / 16);
          const ms = Math.round(share(soundMs, nth));
          await options.onDecode?.(soundMs, nth);
          return await onThread(ms, () => ({ text: `heard ${soundMs}`, decodeMs: ms, realTimeFactor: 1 }));
        },
      },
    });
    clock = r.clock as unknown as Clock;
    r.start(record);
    await r.talk(1_500);
    return r;
  };
  /** The sound each sent message was made of, in ms (the fake decode says "heard <ms>"). */
  const soundOf = (r: Rig): number[] => r.sent.map(item => Number(/heard (\d+)$/u.exec(item.message)?.[1] ?? 0));
  const failureCodes = (r: Rig): (string | undefined)[] =>
    r
      .snapshots()
      .flatMap(item => (item.last?.outcome === 'failed' ? [item.last.code] : item.error ? [item.error.code] : []));
  /** Speaks one sentence, then waits (in 200 ms steps) until it is sent or lost; returns how long after the last word. */
  const sentence = async (r: Rig, ms: number): Promise<number> => {
    await r.talk(ms, { loud: true });
    let waited = 0;
    while (r.sent.length === 0 && waited < 60_000 && r.snapshot().last?.outcome !== 'failed') {
      await r.talk(200);
      waited += 200;
    }
    await r.talk(3_000);
    return waited;
  };

  /** Decode time over sound time -> how long after the last word the one 5 s sentence is sent (within 1.2 s: the loop steps 200 ms). */
  const WAITS: readonly (readonly [number, number])[] = [
    [0.36, 3_800],
    [0.6, 4_800],
    [1.0, 10_000],
    [1.5, 10_800],
    [2.0, 16_200],
    [3.0, 29_000],
  ];
  for (const [ratio, expected] of WAITS) {
    test(`ratio ${ratio}: a 5 s sentence is sent once, whole, about ${expected / 1000} s after its last word`, async () => {
      const r = await lane(ms => ms * ratio);
      const waited = await sentence(r, 5_000);
      expect(failureCodes(r)).toEqual([]);
      expect(r.sent).toHaveLength(1);
      expect(soundOf(r)[0]).toBeGreaterThanOrEqual(5_000);
      expect(Math.abs(waited - expected)).toBeLessThanOrEqual(1_200);
    });
  }

  test('two 5 s sentences 2 s apart at ratio 1.2 are both sent, whole, in order', async () => {
    const r = await lane(ms => ms * 1.2);
    await r.talk(5_000, { loud: true });
    await r.talk(2_000);
    await r.talk(5_000, { loud: true });
    await r.talk(40_000);
    expect(failureCodes(r)).toEqual([]);
    expect(r.sent).toHaveLength(2);
    expect(soundOf(r).every(ms => ms >= 5_000)).toBe(true);
  });

  test('a 7 s sentence spoken during a 9 s final decode is sent whole, after the first', async () => {
    const r = await lane(ms => (ms > 4_900 && ms < 6_500 ? 9_000 : 100));
    await r.talk(5_000, { loud: true });
    await r.talk(2_500);
    await r.talk(7_000, { loud: true });
    await r.talk(40_000);
    expect(failureCodes(r)).toEqual([]);
    expect(r.sent).toHaveLength(2);
    expect(soundOf(r)[1]).toBeGreaterThanOrEqual(7_000);
  });

  test('an engine stuck 25 s inside a 30 s sentence sends nothing of it, says engine_behind, and the next sentence is whole', async () => {
    const r = await lane((_ms, nth) => (nth === 2 ? 25_000 : 100));
    await r.talk(30_000, { loud: true });
    await r.talk(10_000);
    expect(r.sent).toEqual([]); // not even the end of the sentence, which is a sentence without its beginning
    expect(failureCodes(r)).toContain('engine_behind');
    await r.talk(3_000, { loud: true });
    await r.talk(8_000);
    expect(r.sent).toHaveLength(1);
    expect(soundOf(r)[0]).toBeGreaterThanOrEqual(3_000);
    expect(soundOf(r)[0]).toBeLessThan(4_500);
  });

  test('more than 20 s of only silence waiting is not a lost turn: it is nothing, and the next sentence is whole', async () => {
    let hold: (() => void) | undefined;
    let armed = false;
    const r = await rig({
      engine: {
        detectSpeech: async samples => {
          if (armed) {
            armed = false;
            await new Promise<void>(resolve => {
              hold = resolve;
            });
          }
          return fakeSpans(samples);
        },
      },
    });
    r.start(chat);
    await r.talk(1_500);
    armed = true;
    await r.talk(25_000); // the pause check is held 25 s while only quiet arrives
    hold?.();
    await r.talk(2_000);
    expect(failureCodes(r)).toEqual([]);
    expect(r.snapshot().turn).toBe(0);
    await r.talk(3_000, { loud: true });
    await r.talk(4_000);
    expect(r.sent).toHaveLength(1);
  });

  test('a person who goes on speaking while the check is late, with no pause between, is ONE message', async () => {
    const r = await lane(ms => ms * 1.5);
    await r.talk(4_000, { loud: true });
    await r.talk(300); // under the 0.5 s a Quick pause needs: not a pause
    await r.talk(4_000, { loud: true });
    await r.talk(40_000);
    expect(failureCodes(r)).toEqual([]);
    expect(r.sent).toHaveLength(1);
    expect(soundOf(r)[0]).toBeGreaterThanOrEqual(8_000);
  });

  test('muting while the check is late: what was said before the mute is still sent, late', async () => {
    const r = await lane(ms => ms * 1.5);
    await r.talk(5_000, { loud: true });
    await r.talk(40, { control: 'muted' });
    await r.talk(30_000, { control: 'muted' });
    expect(failureCodes(r)).toEqual([]);
    expect(r.sent).toHaveLength(1);
    expect(soundOf(r)[0]).toBeGreaterThanOrEqual(5_000);
  });

  test('ending the call while the check is late: nothing is sent, and the page was told it was behind', async () => {
    const r = await lane(ms => ms * 1.5, { ...chat, behind: 1 });
    await r.talk(5_000, { loud: true });
    await r.talk(1_000);
    expect(r.snapshots().some(item => item.behind === true)).toBe(true);
    await r.talk(40, { control: 'end' });
    await r.talk(30_000);
    expect(r.sent).toEqual([]);
    expect(r.closes.length).toBeGreaterThan(0);
  });

  test('a FINAL decode that fails keeps the sound that came after it: that is a new sentence, and it is sent whole', async () => {
    // The first sentence's final decode (5.6 s of sound) never answers; the second sentence (3 s) is said while it hangs. Only that
    // decode hangs: the pause check (detectSpeech) is a different call and still answers.
    const r = await rig({
      engine: {
        detectSpeech: async samples => fakeSpans(samples),
        transcribe: async samples =>
          samples.length >= 5_000 * 16
            ? await new Promise(() => undefined)
            : { text: `heard ${Math.round(samples.length / 16)}`, decodeMs: 1, realTimeFactor: 0 },
      },
    });
    r.start(chat);
    await r.talk(1_500);
    await r.talk(5_000, { loud: true });
    await r.talk(1_500);
    await r.talk(3_000, { loud: true });
    await r.talk(35_000);
    expect(failureCodes(r)).toContain('engine_timeout');
    expect(r.sent).toHaveLength(1);
    expect(soundOf(r)[0]).toBeGreaterThanOrEqual(3_000);
    expect(soundOf(r)[0]).toBeLessThan(4_500);
  });

  test('a mute clears the skip: the first sentence after unmuting is NOT skipped', async () => {
    const r = await lane((_ms, nth) => (nth === 2 ? 25_000 : 100));
    await r.talk(24_000, { loud: true }); // the turn is given up at 20 s of sound waiting; the rest of the sentence is skipped
    await r.talk(80, { control: 'muted' });
    await r.talk(2_000, { control: 'muted' });
    await r.talk(80, { control: 'unmuted' });
    await r.talk(3_000, { loud: true });
    await r.talk(30_000);
    expect(failureCodes(r)).toContain('engine_behind');
    expect(r.sent).toHaveLength(1);
    expect(soundOf(r)[0]).toBeGreaterThanOrEqual(3_000);
    expect(soundOf(r)[0]).toBeLessThan(4_500);
  });

  test('sound that would overflow the cap fails the turn: it is never sent with a hole', async () => {
    let calls = 0;
    const releases: (() => void)[] = [];
    const r = await rig({
      engine: {
        detectSpeech: async samples => {
          calls += 1;
          if (calls === 1 || calls === 2) return fakeSpans(samples);
          await new Promise<void>(resolve => {
            releases.push(resolve);
          });
          return fakeSpans(samples);
        },
      },
    });
    r.start(chat);
    await r.talk(1_500);
    for (let at = 0; at < 150_000; at += 200) await r.talk(200, { loud: true });
    for (const release of releases.splice(0)) release();
    await r.talk(5_000);
    for (const release of releases.splice(0)) release();
    await r.talk(5_000);
    expect(r.sent).toEqual([]);
    expect(failureCodes(r)).toContain('engine_behind');
  }, 60_000);

  test('`behind` goes only to a page that asked for it in its start record, and clears once the turn is sent', async () => {
    const asked = await lane(ms => ms * 1.5, { ...chat, behind: 1 });
    await sentence(asked, 5_000);
    expect(asked.snapshots().some(item => item.behind === true)).toBe(true);
    expect(asked.snapshot().behind).toBeUndefined();
    const silent = await lane(ms => ms * 1.5);
    await sentence(silent, 5_000);
    expect(silent.snapshots().every(item => !('behind' in item))).toBe(true);
  });

  test('`behind` is not said for a turn that is merely being decoded in time', async () => {
    const r = await lane(ms => ms * 0.2, { ...chat, behind: 1 });
    await sentence(r, 5_000);
    expect(r.sent).toHaveLength(1);
    expect(r.snapshots().some(item => item.behind === true)).toBe(false);
  });

  /** As `lane`, and `held.detect` holds the NEXT pause check (detectSpeech) for that many ms of the one thread. */
  const laneHeld = async (share: (soundMs: number, nth: number) => number) => {
    const held = { detect: 0 };
    let clock: Clock | undefined;
    let tail: Promise<unknown> = Promise.resolve();
    let nth = 0;
    const onThread = async <T>(ms: number, value: () => T): Promise<T> => {
      const run = tail.then(async () => {
        if (ms > 0) await new Promise<void>(resolve => (clock as Clock).after(ms as never, resolve));
        return value();
      });
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return await run;
    };
    const r = await rig({
      engine: {
        detectSpeech: async samples => {
          const ms = held.detect;
          held.detect = 0;
          return await onThread(ms, () => fakeSpans(samples));
        },
        transcribe: async samples => {
          nth += 1;
          const soundMs = Math.round(samples.length / 16);
          const ms = Math.round(share(soundMs, nth));
          return await onThread(ms, () => ({ text: `heard ${soundMs}`, decodeMs: ms, realTimeFactor: 1 }));
        },
      },
    });
    clock = r.clock as unknown as Clock;
    r.start(chat);
    await r.talk(1_500);
    return { r, held };
  };
  /** Speaks until a turn has been given up (the engine is stuck 25 s in its second decode). */
  const untilGivenUp = async (r: Rig): Promise<void> => {
    for (let at = 0; at < 60_000 && !r.snapshots().some(item => item.last?.outcome === 'failed'); at += 200)
      await r.talk(200, { loud: true });
  };

  test('after a give-up, a whole new sentence is sent even when the next look is slow (the skip ends at the first pause, not at the end of the last voice)', async () => {
    const { r, held } = await laneHeld((_ms, nth) => (nth === 2 ? 25_000 : 100));
    await untilGivenUp(r);
    held.detect = 7_000; // the next look takes 7 s: the rest of the old sentence, a pause and the new sentence all wait in the buffer
    await r.talk(1_000, { loud: true });
    await r.talk(1_500);
    await r.talk(3_000, { loud: true });
    await r.talk(11_000);
    expect(failureCodes(r)).toContain('engine_behind');
    expect(r.sent).toHaveLength(1);
    expect(soundOf(r)[0]).toBeGreaterThanOrEqual(3_000);
    expect(soundOf(r)[0]).toBeLessThan(4_500);
  });

  test('after a give-up, a whole new sentence is sent when the look is quick (control)', async () => {
    const { r } = await laneHeld((_ms, nth) => (nth === 2 ? 25_000 : 100));
    await untilGivenUp(r);
    await r.talk(1_000, { loud: true });
    await r.talk(1_500);
    await r.talk(3_000, { loud: true });
    await r.talk(11_000);
    expect(r.sent).toHaveLength(1);
    expect(soundOf(r)[0]).toBeGreaterThanOrEqual(3_000);
    expect(soundOf(r)[0]).toBeLessThan(4_500);
  });

  test('a mute and an unmute that both fall inside one wait end the skipped sentence: the 20 s sentence after them is whole', async () => {
    const { r } = await laneHeld((_ms, nth) => (nth === 2 ? 25_000 : 100));
    await r.talk(8_000, { loud: true });
    await r.talk(80, { control: 'muted' });
    await r.talk(1_000, { control: 'muted' });
    await r.talk(80, { control: 'unmuted' });
    await r.talk(20_000, { loud: true });
    await r.talk(30_000);
    expect(r.sent).toHaveLength(1);
    expect(soundOf(r)[0]).toBeGreaterThanOrEqual(20_000);
  });

  test('150 s of silence behind a stuck look is not a refusal: the good 3 s sentence after it is sent', async () => {
    const { r, held } = await laneHeld(() => 100);
    held.detect = 150_000;
    await r.talk(152_000);
    await r.talk(3_000, { loud: true });
    await r.talk(8_000);
    expect(failureCodes(r)).toEqual([]);
    expect(r.sent).toHaveLength(1);
    expect(soundOf(r)[0]).toBeGreaterThanOrEqual(3_000);
  }, 60_000);

  test('the two sentences said during one long final decode go as ONE message after the first (nothing is lost)', async () => {
    const { r } = await laneHeld(ms => (ms > 4_900 && ms < 6_500 ? 14_000 : 100));
    await r.talk(5_000, { loud: true });
    await r.talk(1_500);
    await r.talk(3_000, { loud: true });
    await r.talk(2_000);
    await r.talk(3_000, { loud: true });
    await r.talk(40_000);
    expect(failureCodes(r)).toEqual([]);
    expect(r.sent).toHaveLength(2);
    expect(soundOf(r)[1]).toBeGreaterThanOrEqual(8_000);
  });
});
