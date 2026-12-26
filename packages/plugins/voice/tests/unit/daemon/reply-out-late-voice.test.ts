import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { encodeSpeakFrame, type ReplySpeakerApi } from '../../../contract/index.ts';
import { ReplyOut } from '../../../daemon/lib/stream/reply-out.ts';
import { nextTurn } from '../../support/turns.ts';

/**
 * A voice that loads too slowly was silent for the rest of the call (2026-12-25, found by castiel): the stream gave up after 20 s,
 * and a load that ended well at second 21 found the stream settled, so every line after it failed with `reply_voice_absent`.
 * ReplyOut on its own, with its own clock.
 */

const settle = async (): Promise<void> => {
  for (let round = 0; round < 8; round += 1) await nextTurn();
};

type Warm = () => Promise<void>;

const rig = (options: { installed?: boolean; warm: Warm }) => {
  const clock = fixedClock();
  const logs: { message: string; fields?: Record<string, string | number | boolean> }[] = [];
  const spoken: string[] = [];
  const counts = { warm: 0 };
  const reply: ReplySpeakerApi = {
    view: async () =>
      ({ state: options.installed === false ? 'absent' : 'ready' }) as Awaited<ReturnType<ReplySpeakerApi['view']>>,
    warm: async () => {
      counts.warm += 1;
      await options.warm();
    },
    speak: async text => {
      spoken.push(text);
      return { samples: new Float32Array(text.length * 160).fill(0.5), speakMs: 1 };
    },
  };
  const out = new ReplyOut({
    reply,
    clock,
    streamId: 'late1',
    log: { info: (message, fields) => void logs.push({ message, fields }) },
    ended: () => false,
    noteSoon: () => undefined,
    pauseMs: () => 1_000,
    encode: async samples => Array.from({ length: Math.ceil(samples.length / 640) }, () => Uint8Array.of(1)),
    backlogBytes: () => 0,
    backlogLimitBytes: () => 1_000_000,
    areaBytes: () => 10_000,
  });
  const line = async (id: number, text: string): Promise<void> => {
    out.onFrame(encodeSpeakFrame({ t: 'speak', id, text }));
    await settle();
  };
  return { clock, out, logs, spoken, counts, line };
};

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
};

describe('a reply voice that is late or that failed once', () => {
  test('(a) a load that answers after 21 s makes the stream ready after all: the next line is spoken', async () => {
    const load = deferred();
    const r = rig({ warm: () => load.promise });
    r.out.begin();
    await settle();
    await r.clock.advance(21_000);
    await settle();
    // The deadline passed: the stream is absent and says so.
    expect(r.out.state).toBe('absent');
    load.resolve();
    await settle();
    expect(r.out.state).toBe('ready');
    await r.line(0, 'Hello there.');
    expect(r.spoken).toEqual(['Hello there.']);
    const sound = r.out.nextSound();
    expect(sound?.audio.failed).toBeUndefined();
    expect(sound?.audio.samples).toBeGreaterThan(0);
    expect(r.logs.filter(entry => entry.message === 'voice.reply.warm').map(entry => entry.fields?.outcome)).toEqual([
      'timeout',
      'late',
    ]);
    expect(r.counts.warm).toBe(1);
  });

  test('(b) a load that fails once: the next line loads again and is spoken', async () => {
    let calls = 0;
    const r = rig({
      warm: async () => {
        calls += 1;
        if (calls === 1) throw new Error('no memory');
      },
    });
    r.out.begin();
    await settle();
    expect(r.out.state).toBe('absent');
    expect(r.spoken).toEqual([]);
    await r.line(0, 'Hello there.');
    expect(r.counts.warm).toBe(2);
    expect(r.out.state).toBe('ready');
    expect(r.spoken).toEqual(['Hello there.']);
    expect(r.out.nextSound()?.audio.failed).toBeUndefined();
  });

  test('(c) no voice installed: the stream stays absent, no load starts, and the line goes to the device', async () => {
    const r = rig({ installed: false, warm: async () => undefined });
    r.out.begin();
    await settle();
    expect(r.out.state).toBe('absent');
    await r.line(0, 'Hello there.');
    expect(r.out.state).toBe('absent');
    expect(r.counts.warm).toBe(0);
    expect(r.spoken).toEqual([]);
    expect(r.out.nextSound()?.audio.failed).toBe('reply_voice_absent');
  });

  test('(d) a line that comes while the late load still runs waits for it (one load at a time) and is spoken when it ends', async () => {
    const load = deferred();
    const r = rig({ warm: () => load.promise });
    r.out.begin();
    await settle();
    await r.clock.advance(21_000);
    await settle();
    expect(r.out.state).toBe('absent');
    await r.line(0, 'Hello there.');
    // It waits as it does while the voice loads, and no second load starts.
    expect(r.out.state).toBe('loading');
    expect(r.counts.warm).toBe(1);
    expect(r.spoken).toEqual([]);
    load.resolve();
    await settle();
    expect(r.out.state).toBe('ready');
    expect(r.spoken).toEqual(['Hello there.']);
  });

  test('(e) a late load that never ends hands the waiting line to the device after its own 20 s', async () => {
    const r = rig({ warm: () => new Promise<void>(() => undefined) });
    r.out.begin();
    await settle();
    await r.clock.advance(21_000);
    await settle();
    await r.line(0, 'Hello there.');
    expect(r.out.state).toBe('loading');
    await r.clock.advance(21_000);
    await settle();
    expect(r.out.state).toBe('absent');
    expect(r.out.nextSound()?.audio.failed).toBe('reply_voice_slow');
    expect(r.counts.warm).toBe(1);
  });
});
