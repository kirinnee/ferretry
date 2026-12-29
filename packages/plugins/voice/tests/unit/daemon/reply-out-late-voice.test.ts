import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { encodeSpeakFrame, type ReplySpeakerApi, VoiceEngineError } from '../../../contract/index.ts';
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

type Warm = (when?: { readonly early: true } | { readonly anyway: true }) => Promise<void>;

const rig = (options: {
  installed?: boolean;
  looks?: ('not_installed' | 'installing' | 'failed' | 'ready')[];
  warm: Warm;
  tooSlow?: true;
  held?: { open: number };
  /** The codec, and how many samples a piece has: a suite of the first piece's two parts supplies its own. */
  encode?: (samples: Int16Array) => Promise<Uint8Array[]>;
  pieceSamples?: number;
}) => {
  const clock = fixedClock();
  const logs: { message: string; fields?: Record<string, string | number | boolean> }[] = [];
  const spoken: string[] = [];
  const counts = { warm: 0 };
  const reply: ReplySpeakerApi = {
    view: async () =>
      ({
        state: options.looks?.shift() ?? (options.installed === false ? 'not_installed' : 'ready'),
        ...(options.tooSlow === undefined ? {} : { tooSlow: options.tooSlow }),
      }) as Awaited<ReturnType<ReplySpeakerApi['view']>>,
    warm: async when => {
      counts.warm += 1;
      await options.warm(when);
    },
    ...(options.held === undefined
      ? {}
      : {
          hold: () => {
            const { held } = options;
            if (held !== undefined) held.open += 1;
            return () => {
              if (held !== undefined) held.open -= 1;
            };
          },
        }),
    speak: async text => {
      spoken.push(text);
      return { samples: new Float32Array(options.pieceSamples ?? text.length * 160).fill(0.5), speakMs: 1 };
    },
  };
  const out = new ReplyOut({
    reply,
    clock,
    streamId: 'late1',
    log: { info: (message, fields) => void logs.push({ message, fields }) },
    slowClass: () => false,
    ended: () => false,
    noteSoon: () => undefined,
    pauseMs: () => 1_000,
    encode:
      options.encode ??
      (async samples => Array.from({ length: Math.ceil(samples.length / 640) }, () => Uint8Array.of(1))),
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

  test('(f) a voice that is installing at the first look and cannot load yet: the next line tries again and is spoken', async () => {
    let calls = 0;
    const r = rig({
      looks: ['installing', 'installing'],
      warm: async () => {
        calls += 1;
        if (calls === 1) throw new Error('nothing to load yet');
      },
    });
    r.out.begin();
    await settle();
    expect(r.out.state).toBe('absent');
    await r.line(0, 'Hello there.');
    expect(r.counts.warm).toBe(2);
    expect(r.out.state).toBe('ready');
    expect(r.spoken).toEqual(['Hello there.']);
  });

  test('(g) a call opened while the fast voice downloads loads the voice that is on the disk: the first line is spoken', async () => {
    const r = rig({ looks: ['installing', 'installing', 'installing'], warm: async () => undefined });
    r.out.begin();
    await settle();
    expect(r.out.state).toBe('ready');
    await r.line(0, 'Hello there.');
    expect(r.spoken).toEqual(['Hello there.']);
    expect(r.counts.warm).toBe(1);
    expect(r.out.nextSound()?.audio.failed).toBeUndefined();
  });

  test('(f2) a voice that FAILED at the first look and cannot load is tried again by the next line, and a not installed one is not', async () => {
    let calls = 0;
    const failed = rig({
      looks: ['failed', 'ready'],
      warm: async () => {
        calls += 1;
        if (calls === 1) throw new Error('stopped');
      },
    });
    failed.out.begin();
    await settle();
    await failed.line(0, 'Hello there.');
    expect(failed.spoken).toEqual(['Hello there.']);
    const none = rig({ looks: ['not_installed', 'ready'], warm: async () => undefined });
    none.out.begin();
    await settle();
    await none.line(0, 'Hello there.');
    expect(none.spoken).toEqual([]);
    expect(none.out.state).toBe('absent');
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

  test('(h) a late load that FAILS while a line waits for it hands that line to the device at once, and the next line loads again', async () => {
    let fail: (reason: Error) => void = () => undefined;
    let loads = 0;
    const r = rig({
      warm: () => {
        loads += 1;
        return loads === 1 ? new Promise<void>((_, reject) => (fail = reject)) : Promise.resolve();
      },
    });
    r.out.begin();
    await settle();
    await r.clock.advance(21_000);
    await settle();
    await r.line(0, 'Hello there.');
    expect(r.out.state).toBe('loading');
    fail(new Error('the voice broke'));
    await settle();
    expect(r.out.state).toBe('absent');
    expect(r.out.nextSound()?.audio.failed).toBe('reply_voice_absent');
    await r.line(1, 'And again.');
    expect(r.out.state).toBe('ready');
    expect(r.spoken).toEqual(['And again.']);
    expect(r.counts.warm).toBe(2);
  });

  test('(i) the first piece goes to the codec in two parts; when the second part fails, the sound of the first is sent and the line then fails', async () => {
    const parts: number[] = [];
    const r = rig({
      warm: async () => undefined,
      pieceSamples: 48_000,
      encode: async samples => {
        parts.push(samples.length);
        if (parts.length === 2) throw new Error('the codec broke');
        return Array.from({ length: Math.ceil(samples.length / 640) }, () => Uint8Array.of(1));
      },
    });
    r.out.begin();
    await settle();
    await r.line(0, 'Hello there.');
    expect(parts).toEqual([16_000, 32_000]);
    let sent = 0;
    let failed: string | undefined;
    for (let tick = 0; tick < 10; tick += 1) {
      const sound = r.out.nextSound();
      sent += sound?.audio.samples ?? 0;
      failed ??= sound?.audio.failed;
      await r.clock.advance(200);
    }
    expect(sent).toBe(16_000);
    expect(failed).toBe('reply_voice_failed');
    expect(r.logs.find(entry => entry.message === 'voice.stream.speak_failed')?.fields).toMatchObject({
      line: 0,
      piece: 1,
    });
  });
});

describe('why the reply voice does not speak', () => {
  const slow = () => Promise.reject(new VoiceEngineError('too_slow', 'too slow'));

  test('too slow: absent with that reason, let go of at once, no line starts another load, and each line is told why', async () => {
    const held = { open: 0 };
    const r = rig({ tooSlow: true, held, warm: slow });
    r.out.begin();
    expect(held.open).toBe(1);
    await settle();
    expect([r.out.state, r.out.why, held.open]).toEqual(['absent', 'too_slow', 0]);
    await r.line(0, 'Hello there.');
    expect(r.counts.warm).toBe(1);
    expect(r.out.nextSound()?.audio.failed).toBe('reply_voice_too_slow');
    r.out.end();
    expect(held.open).toBe(0);
  });

  test('an old "too slow" that is measured again: said while it loads, gone once it is through', async () => {
    const load = deferred();
    const r = rig({ tooSlow: true, warm: () => load.promise });
    r.out.begin();
    await settle();
    expect([r.out.state, r.out.why]).toEqual(['loading', 'too_slow']);
    load.resolve();
    await settle();
    expect([r.out.state, r.out.why]).toEqual(['ready', undefined]);
  });

  test('wanted anyway: the voice is asked with that, and nothing says "too slow"', async () => {
    const asked: unknown[] = [];
    const load = deferred();
    const r = rig({
      tooSlow: true,
      warm: async when => {
        asked.push(when);
        await load.promise;
      },
    });
    r.out.begin(true);
    await settle();
    expect(asked).toEqual([{ anyway: true }]);
    expect([r.out.state, r.out.why]).toEqual(['loading', undefined]);
  });

  test('none installed, one being installed, and one that did not start', async () => {
    const none = rig({ installed: false, warm: async () => undefined });
    none.out.begin();
    await settle();
    expect([none.out.state, none.out.why]).toEqual(['absent', 'not_installed']);

    const coming = rig({ looks: ['installing'], warm: () => Promise.reject(new Error('not yet')) });
    coming.out.begin();
    await settle();
    expect([coming.out.state, coming.out.why]).toEqual(['absent', 'installing']);
    const broken = rig({ warm: () => Promise.reject(new Error('no memory')) });
    broken.out.begin();
    await settle();
    expect([broken.out.state, broken.out.why]).toEqual(['absent', 'not_started']);
  });
});
