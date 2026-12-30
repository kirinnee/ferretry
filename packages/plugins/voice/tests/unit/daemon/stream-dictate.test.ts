import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import {
  STREAM_CLOSES,
  type StreamControl,
  type StreamSnapshot,
  type VoiceSpan,
  type VoiceTurn,
  WordsAssembler,
  decodeDownlinkUnit,
} from '../../../contract/index.ts';
import { spansFromProbabilities, VAD_CHUNK } from '../../../daemon/lib/engine/spans.ts';
import { longQuiets } from '../../../daemon/lib/stream/dictate.ts';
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

/**
 * A socket that goes bad: it delivers like waiting-socket.ts until `choke()`, then takes every frame and delivers none until
 * `release()`; a close throws away what still waits, as the kernel's does.
 */
function badLine(
  arrived: (frame: Uint8Array) => void,
  closed: (code: number, reason: string) => void,
  sent: () => void,
) {
  const waiting: Uint8Array[] = [];
  const listeners = new Set<() => void>();
  let choked = false;
  const socket: SocketDownstream = {
    send(frame) {
      waiting.push(frame as Uint8Array);
      sent();
      if (!choked) queueMicrotask(release);
      return (frame as Uint8Array).byteLength;
    },
    close(code, reason) {
      waiting.length = 0;
      closed(code, reason);
    },
    bufferedBytes: () => waiting.reduce((sum, frame) => sum + frame.byteLength, 0),
    drained(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  function release(): void {
    for (const frame of waiting.splice(0)) arrived(frame);
    for (const listener of [...listeners]) if (listeners.delete(listener)) listener();
  }
  return {
    socket,
    release,
    choke: (): void => {
      choked = true;
    },
  };
}

async function rig(
  options: {
    text?: string;
    mayChat?: () => boolean;
    logged?: [string, object | undefined][];
    codecs?: ReturnType<typeof fakeCodecs>;
    badLine?: boolean;
    openTurn?: () => Promise<VoiceTurn>;
  } = {},
) {
  const clock = fixedClock();
  const frames: Uint8Array[] = [];
  const closes: { code: number; reason: string }[] = [];
  const sent: string[] = [];
  let counter = 0;
  let ended = 0;
  const arrived = (frame: Uint8Array): void => void frames.push(frame);
  // The clock's own count of milliseconds, to say when the last unit went out and when the close came.
  let elapsed = 0;
  let lastSentAt = 0;
  let closedAt: number | undefined;
  const step = async (ms: number): Promise<void> => {
    elapsed += ms;
    await clock.advance(ms);
  };
  const closed = (code: number, reason: string): void => {
    closedAt ??= elapsed;
    closes.push({ code, reason });
  };
  const line =
    options.badLine === true
      ? badLine(arrived, closed, () => {
          lastSentAt = elapsed;
        })
      : undefined;
  const downstream: SocketDownstream = line?.socket ?? waitingSocket(arrived, closed);
  const stream = new VoiceStream({
    engine: {
      detectSpeech: async samples => fakeSpans(samples),
      openTurn:
        options.openTurn ??
        turnsOver(async () => ({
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
      await step(40);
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
    /** Waits in 100 ms steps, `ms` in all. */
    wait: async (ms: number): Promise<void> => {
      for (let at = 0; at < ms; at += 100) await step(100);
    },
    /** How long ago the last unit went out, and how long after it the close came (`undefined`: not yet). */
    sinceLastSend: () => elapsed - lastSentAt,
    closeCameAfter: () => (closedAt === undefined ? undefined : closedAt - lastSentAt),
    release: () => line?.release(),
    choke: () => line?.choke(),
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

/** An engine that keeps what it is given: seconds of sound for each turn it is asked for, and which of them it has finished. */
function listening() {
  const given: number[] = [];
  const finished: number[] = [];
  const openTurn = async (): Promise<VoiceTurn> => {
    const at = given.push(0) - 1;
    return {
      push: async samples => {
        given[at] = (given[at] ?? 0) + samples.length / 16_000;
        return undefined;
      },
      finish: async () => {
        finished.push(at);
        return { text: `part ${at}.`, decodeMs: 10, realTimeFactor: 0.1 };
      },
      cancel: () => undefined,
    };
  };
  return { given, finished, openTurn };
}

describe('a long quiet in a dictation', () => {
  test('is not given to the engine: each spoken part is heard alone, the first while the person is still quiet', async () => {
    const engine = listening();
    const r = await rig({ openTurn: engine.openTurn });
    r.start(dictate);
    await r.talk(400);
    await r.talk(1_000, { loud: true });
    await r.talk(800); // no long quiet yet
    expect(engine.finished).toEqual([]);
    await r.talk(3_200);
    expect(engine.finished).toEqual([0]);
    await r.talk(1_000, { loud: true });
    await r.talk(400);
    await r.talk(200, { control: 'muted' });
    await r.talk(1_000);
    // A second of voice each, with the margin a voice always gets on either side: none of the four seconds between.
    expect(engine.given).toHaveLength(2);
    for (const part of engine.given) {
      expect(part).toBeGreaterThan(1.2);
      expect(part).toBeLessThan(1.9);
    }
    expect(r.revisions().filter(revision => revision.final)).toEqual([{ text: 'part 0. part 1.', final: true }]);
    expect(r.closes).toEqual([STREAM_CLOSES.ended]);
  });

  test('Stop in it asks the engine for nothing more', async () => {
    const engine = listening();
    const r = await rig({ openTurn: engine.openTurn });
    r.start(dictate);
    await r.talk(400);
    await r.talk(1_000, { loud: true });
    await r.talk(3_000);
    await r.talk(200, { control: 'muted' });
    await r.talk(1_000);
    expect(engine.given).toHaveLength(1);
    expect(r.revisions().filter(revision => revision.final)).toEqual([{ text: 'part 0.', final: true }]);
    expect(r.closes).toEqual([STREAM_CLOSES.ended]);
  });

  test('a shorter one is part of the sentence', async () => {
    const engine = listening();
    const r = await rig({ openTurn: engine.openTurn });
    r.start(dictate);
    await r.talk(400);
    await r.talk(1_000, { loud: true });
    await r.talk(800);
    await r.talk(1_000, { loud: true });
    await r.talk(200, { control: 'muted' });
    await r.talk(1_000);
    expect(engine.given).toHaveLength(1);
    expect(engine.given[0]).toBeGreaterThan(2.7);
  });

  test('ends no part of a turn that is no dictation, however long its style waits', async () => {
    const engine = listening();
    const r = await rig({ openTurn: engine.openTurn });
    r.start({ ...dictate, purpose: 'test', style: 'thinker' });
    await r.talk(400);
    await r.talk(1_000, { loud: true });
    await r.talk(1_200); // longer than a dictation's long quiet, shorter than this style's pause
    await r.talk(1_000, { loud: true });
    await r.talk(3_000);
    expect(engine.given).toHaveLength(1);
    expect(engine.given[0]).toBeGreaterThan(3);
  });

  test('is found wherever it lies in what was looked at, and a short one is none', () => {
    const second = 16_000;
    const margin = 0.3 * second;
    const voice = (from: number, to: number): VoiceSpan => ({ start: from * second, end: to * second });
    // Given up to the end of a voice (its margin included) at 1.3 s.
    expect(longQuiets([voice(0, 1), voice(1.5, 2)], 1.3 * second)).toEqual([]);
    expect(longQuiets([voice(0, 1), voice(4, 5)], 1.3 * second)).toEqual([
      { from: 1.3 * second, to: 4 * second - margin },
    ]);
    // A pass that came late sees two of them at once.
    expect(longQuiets([voice(0.5, 1), voice(4, 5), voice(8, 9)], 0.2 * second)).toEqual([
      { from: second + margin, to: 4 * second - margin },
      { from: 5 * second + margin, to: 8 * second - margin },
    ]);
  });
});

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
    // One text, though the engine was asked twice: this one says the same for either side of the pause.
    const said = 'please check the build and tell me what failed';
    expect(finals).toEqual([{ text: `${said} ${said}`, final: true }]);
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

  test('the last unit of a dictation waits for a bad line: the text arrives when the socket empties 3 s after it went out, and nothing closed before', async () => {
    const r = await rig({ badLine: true });
    r.start(dictate);
    await r.talk(400);
    await r.talk(1_000, { loud: true });
    r.choke();
    await r.talk(200, { control: 'muted' });
    await r.talk(1_000);
    expect(r.closes).toEqual([]);
    await r.wait(3_000 - r.sinceLastSend()); // a call's 1 s is long past
    expect(r.closes).toEqual([]);
    r.release();
    await settle();
    expect(r.closes).toEqual([STREAM_CLOSES.ended]);
    expect(r.revisions().filter(revision => revision.final)).toHaveLength(1);
  });

  test('a dictation whose socket never empties is closed 5 s after its last unit, not before', async () => {
    const r = await rig({ badLine: true });
    r.start(dictate);
    await r.talk(400);
    await r.talk(1_000, { loud: true });
    r.choke();
    await r.talk(200, { control: 'muted' });
    await r.talk(1_000);
    await r.wait(8_000);
    expect(r.closes).toEqual([STREAM_CLOSES.ended]);
    const after = r.closeCameAfter() ?? -1;
    expect(after).toBeGreaterThanOrEqual(5_000);
    expect(after).toBeLessThan(5_300);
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
