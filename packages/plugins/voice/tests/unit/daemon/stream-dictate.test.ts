import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import {
  STREAM_CLOSES,
  type StreamControl,
  type StreamSnapshot,
  type VoiceSpan,
  WordsAssembler,
  decodeDownlinkUnit,
} from '../../../contract/index.ts';
import { spansFromProbabilities, VAD_CHUNK } from '../../../daemon/lib/engine/spans.ts';
import { VoiceStream } from '../../../daemon/lib/stream/session.ts';
import { fakeCodecs, uplink } from '../../support/daemon/stream-codec.ts';
import { turnsOver } from '../../support/daemon/turns.ts';
import { nextTurn } from '../../support/turns.ts';
import { waitingSocket } from '../../support/daemon/waiting-socket.ts';

/** V-6a: a dictate stream is `test` plus the final text once per take, then the stream ends. */
const LOUD = 6_000;

const fakeSpans = (samples: Float32Array): readonly VoiceSpan[] => {
  const probabilities: number[] = [];
  for (let at = 0; at + VAD_CHUNK <= samples.length; at += VAD_CHUNK) {
    let peak = 0;
    for (let index = at; index < at + VAD_CHUNK; index += 1) peak = Math.max(peak, Math.abs(samples[index] ?? 0));
    probabilities.push(peak * 32768 >= LOUD ? 0.9 : 0.05);
  }
  return spansFromProbabilities(probabilities, samples.length);
};

const settle = async (): Promise<void> => {
  for (let round = 0; round < 6; round += 1) await nextTurn();
};

const dictate = { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'dictate' } as const;

async function rig(
  options: {
    text?: string;
    mayChat?: () => boolean;
    logged?: [string, object | undefined][];
    codecs?: ReturnType<typeof fakeCodecs>;
  } = {},
) {
  const clock = fixedClock();
  const frames: Uint8Array[] = [];
  const closes: { code: number; reason: string }[] = [];
  const sent: string[] = [];
  let counter = 0;
  let ended = 0;
  const downstream: SocketDownstream = waitingSocket(
    frame => void frames.push(frame),
    (code, reason) => void closes.push({ code, reason }),
  );
  const stream = new VoiceStream({
    engine: {
      detectSpeech: async samples => fakeSpans(samples),
      openTurn: turnsOver(async () => ({
        text: options.text ?? 'please check the build and tell me what failed',
        decodeMs: 10,
        realTimeFactor: 0.1,
      })),
    },
    clock,
    codecs: options.codecs ?? fakeCodecs(),
    downstream,
    streamId: 'abc123',
    nonce: () => (++counter).toString(16).padStart(16, '0'),
    send: async (_ferret, message) => {
      sent.push(message);
      return { ok: true };
    },
    mayChat: options.mayChat ?? (() => true),
    resolveFerret: async reference => reference,
    recordSent: () => undefined,
    claimFerret: () => () => undefined,
    onEnd: () => {
      ended += 1;
    },
    log: { info: (message, fields) => void options.logged?.push([message, fields]) },
  });
  await stream.open();
  let echo: string | undefined;
  const snapshots = (): StreamSnapshot[] => frames.map(frame => decodeDownlinkUnit('clean', frame).snapshot);
  const talk = async (ms: number, opts: { loud?: boolean; control?: StreamControl } = {}): Promise<void> => {
    for (let at = 0; at < ms; at += 40) {
      await clock.advance(40);
      const latest = frames.at(-1);
      if (latest !== undefined) echo = decodeDownlinkUnit('clean', latest).snapshot.nonce;
      // The control rides one unit only, as the browser's does.
      stream.fromClient(
        uplink('clean', { loud: opts.loud === true, control: at === 0 ? (opts.control ?? 'none') : 'none', echo }),
      );
      if (at % 200 === 160) await settle();
    }
    await settle();
  };
  /** Every whole words revision the browser would have assembled, in order. */
  const revisions = (): { text: string; final: boolean }[] => {
    const words = new WordsAssembler();
    const out: { text: string; final: boolean }[] = [];
    for (const snapshot of snapshots()) {
      if (snapshot.words === undefined) continue;
      const whole = words.accept(snapshot.words);
      if (whole !== undefined) out.push({ text: whole.text, final: whole.final });
    }
    return out;
  };
  return {
    stream,
    talk,
    revisions,
    snapshots,
    closes,
    sent,
    start: (record: object) => stream.fromClient(JSON.stringify(record)),
    get ended() {
      return ended;
    },
  };
}

describe('dictation on the machine (V-6a)', () => {
  test('the take is heard live, a pause does not end it, and Stop (the mute) delivers the final text once, then the stream ends', async () => {
    const r = await rig();
    r.start(dictate);
    await r.talk(400); // the engine loads
    await r.talk(1_200, { loud: true });
    expect(r.closes).toEqual([]);
    // A long pause (far past the 1.5 s that ends a voice-mode turn) is part of the take.
    await r.talk(4_000);
    expect(r.closes).toEqual([]);
    await r.talk(800, { loud: true });
    expect(r.closes).toEqual([]);
    expect(r.revisions().every(revision => !revision.final)).toBe(true);
    // Stop: the device mutes, then waits for the words.
    await r.talk(200, { control: 'muted' });
    await r.talk(1_000);
    const finals = r.revisions().filter(revision => revision.final);
    expect(finals).toEqual([{ text: 'please check the build and tell me what failed', final: true }]);
    expect(r.closes).toEqual([STREAM_CLOSES.ended]);
    expect(r.ended).toBe(1);
    const last = r
      .snapshots()
      .filter(snapshot => snapshot.last !== undefined)
      .at(-1);
    expect(last?.last).toEqual({ turn: 1, outcome: 'heard' });
  });

  test('a Stop pressed while the sound codec still waits to be opened delivers the words all the same', async () => {
    const codecs = fakeCodecs();
    const held = codecs.holdDecodes();
    const r = await rig({ codecs });
    r.start(dictate);
    await r.talk(1_000, { loud: true });
    await r.talk(200, { control: 'muted' });
    await r.talk(2_000);
    expect(r.closes).toEqual([]);
    expect(r.revisions()).toEqual([]);
    held.release();
    await settle();
    await r.talk(1_000);
    expect(r.revisions().filter(revision => revision.final)).toEqual([
      { text: 'please check the build and tell me what failed', final: true },
    ]);
    expect(r.closes).toEqual([STREAM_CLOSES.ended]);
  });

  test('a long dictation arrives whole: its last piece goes out in the same moment as the end of the stream', async () => {
    const text = Array.from({ length: 400 }, (_, index) => `word${index}`).join(' ');
    const r = await rig({ text });
    r.start(dictate);
    await r.talk(400);
    await r.talk(1_200, { loud: true });
    await r.talk(200, { control: 'muted' });
    await r.talk(2_000);
    expect(r.revisions().filter(revision => revision.final)).toEqual([{ text, final: true }]);
    expect(r.closes).toEqual([STREAM_CLOSES.ended]);
  });

  test("the product's own words the engine misheard are put right in the final text, and the start log names the link class", async () => {
    const logged: [string, object | undefined][] = [];
    const r = await rig({ text: 'Demons restart; ask cloud code about the Fair tree daemon and a fair try.', logged });
    r.start(dictate);
    await r.talk(400);
    await r.talk(1_000, { loud: true });
    await r.talk(200, { control: 'muted' });
    await r.talk(1_000);
    expect(r.revisions().filter(revision => revision.final)).toEqual([
      { text: 'Daemons restart; ask Claude Code about the Ferretry daemon and a fair try.', final: true },
    ]);
    const start = logged.find(([message]) => message === 'voice.stream.start');
    expect(start?.[1]).toEqual({ purpose: 'dictate', class: 'clean', stream: 'abc123' });
  });

  test('it never sends to a ferret and never needs the fleet grant', async () => {
    const r = await rig({ mayChat: () => false });
    r.start(dictate);
    await r.talk(400);
    await r.talk(1_000, { loud: true });
    await r.talk(200, { control: 'muted' });
    await r.talk(1_000);
    expect(r.sent).toEqual([]);
    expect(r.snapshots().some(snapshot => snapshot.error !== undefined)).toBe(false);
    expect(r.closes).toEqual([STREAM_CLOSES.ended]);
  });

  test('a take of silence answers "no words" and ends, rather than waiting for ever', async () => {
    const r = await rig();
    r.start(dictate);
    await r.talk(1_000);
    await r.talk(200, { control: 'muted' });
    await r.talk(1_000);
    expect(r.revisions()).toEqual([]);
    const last = r
      .snapshots()
      .filter(snapshot => snapshot.last !== undefined)
      .at(-1);
    expect(last?.last).toMatchObject({ outcome: 'dropped', code: 'no_words' });
    expect(r.closes).toEqual([STREAM_CLOSES.ended]);
  });

  test('a long transcript is delivered whole before the stream ends', async () => {
    const long = Array.from({ length: 400 }, (_, index) => `word${index}`).join(' ');
    const r = await rig({ text: long });
    r.start(dictate);
    await r.talk(400);
    await r.talk(1_000, { loud: true });
    await r.talk(200, { control: 'muted' });
    await r.talk(4_000);
    expect(r.revisions().filter(revision => revision.final)).toEqual([{ text: long, final: true }]);
    expect(r.closes).toEqual([STREAM_CLOSES.ended]);
  });

  test('a dictate start that asks for the reply voice or a pause style is a protocol error', async () => {
    for (const extra of [{ reply: 'machine' }, { style: 'quick' }]) {
      const r = await rig();
      r.start({ ...dictate, ...extra });
      expect(r.closes).toEqual([STREAM_CLOSES.protocol]);
    }
  });

  test('a dictate stream refuses a speak frame: it did not ask for the reply voice', async () => {
    const r = await rig();
    r.start(dictate);
    r.stream.fromClient(JSON.stringify({ t: 'speak', id: 0, text: 'hello' }));
    expect(r.closes).toEqual([STREAM_CLOSES.protocol]);
  });
});
