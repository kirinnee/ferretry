import { describe, expect, test } from 'bun:test';
import { encodeHushFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { STOP_ALONE_MS } from '../../../daemon/lib/stream/stop-alone.ts';
import { SPEAKER_THRESHOLDS } from '../../../daemon/lib/speaker/thresholds.ts';
import { stopIsCallers } from '../../../daemon/lib/stream/stop-verdict.ts';
import { CALLER, OTHER, chat, rig, spoken, turn, FakeEmbedder } from '../../support/daemon/speaker-rig.ts';

/**
 * A BARE STOP SAID BY THE CALLER IS NEVER LOST (a false stop costs little; a lost one lets the ferret's work run on).
 * (a) the speaker lock judging it `speaker_unsure` no longer drops it; a confident `other_speaker` still does;
 * (b) a bare stop dropped over the reply that the page never cuts for is sent by the machine itself after STOP_ALONE_MS.
 */

const LONG = 'x'.repeat(900);
/** Cosine 0.438 to the caller: between the short-turn bars (0.3 other, 0.45 strong), so a short turn is `unsure`. */
const BORDER = Float32Array.of(Math.cos((64 * Math.PI) / 180), Math.sin((64 * Math.PI) / 180), 0, 0);

describe('(a) the speaker lock never drops an unsure bare stop', () => {
  /** Locked on the caller, an owner turn, then 16 s of quiet: a short turn in `voice` that decodes as `said`. */
  const later = async (voice: Float32Array, said: string, ms: number) => {
    const fake = new FakeEmbedder();
    let heard = 'please check the build';
    const r = await rig({ speaker: fake, words: () => heard });
    r.start({ ...chat, speaker: 'on' });
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    expect(r.sent).toHaveLength(1);
    await r.talk(16_000);
    heard = said;
    fake.voice = voice;
    await r.talk(ms, true);
    await r.talk(3_000);
    return r;
  };

  test('a short bare "Stop." scoring 0.43, 16 s after the owner, reaches the ferret exactly once', async () => {
    const r = await later(BORDER, 'Stop.', 600);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('[cut after: nothing] [interrupted: the person stopped you');
    expect(r.sentIds).toHaveLength(2);
    expect(new Set(r.sentIds).size).toBe(2);
  });

  test('a confident other voice saying "Stop." (judged other_speaker) stays dropped', async () => {
    const r = await later(OTHER, 'Stop.', 3_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    expect(r.sent).toHaveLength(1);
  });

  test('a sentence with "stop" in it is not a bare stop: an unsure one is held (V2), then dropped unsent', async () => {
    const r = await later(BORDER, 'Stop, use the other file.', 600);
    expect(r.sent).toHaveLength(1); // held for more speech, nothing sent
    await r.talk(6_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'speaker_unsure' });
    expect(r.sent).toHaveLength(1);
  });
});

describe('(b) a bare stop over the reply goes to the ferret once, whether or not the page cuts', () => {
  /** A machine voice playing a long reply, the owner's "Stop." over it: advances until the drop is settled. */
  const dropped = async (options: Parameters<typeof rig>[0] = {}) => {
    const r = await rig({ reply: spoken().reply, words: () => 'Stop.', ...options });
    r.start({ ...chat, reply: 'machine', speaker: 'off' });
    await r.talk(1_500);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    for (let at = 0; at < 6_000 && r.snapshot().last?.outcome !== 'dropped'; at += 40) await r.talk(40, at < 600);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    return r;
  };
  const STOP_AND_WAIT = '[interrupted: the person stopped you and said nothing else.';

  test('the page never cuts: nothing goes before the bound, then ONE stop and wait goes, under a stable id', async () => {
    const r = await dropped();
    const turnNumber = r.snapshot().last?.turn;
    await r.talk(STOP_ALONE_MS - 400);
    expect(r.sent).toEqual([]);
    await r.talk(800);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
    expect(r.sent[0]).toContain('[cut after: nothing]');
    expect(r.sent[0]).not.toContain('(voice');
    expect(r.sentIds).toEqual([`spk123:stop:${turnNumber}`]);
    await r.talk(20_000);
    expect(r.sent).toHaveLength(1);
  });

  test('the page cuts for it: the cut note is the one stop and wait, and the bound adds none; latency is the note path', async () => {
    const r = await dropped();
    const at = r.clock.nowMs();
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, r.snapshot().last?.turn));
    let sentAt: number | undefined;
    for (let ms = 0; ms < 8_000; ms += 40) {
      await r.talk(40);
      if (sentAt === undefined && r.sent.length > 0) sentAt = r.clock.nowMs();
    }
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain('[cut after:');
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
    // Unchanged from the base (520 ms there too): the note goes one pause after the cut, never held back for the bound.
    expect(sentAt).toBeDefined();
    expect((sentAt as number) - at).toBeLessThan(STOP_ALONE_MS);
  });

  test('a cut that left no note (every word was heard) still ends in ONE stop and wait, from the machine', async () => {
    const r = await dropped();
    // The page hushed at the very end of the line: nothing was left unheard, so no note waits.
    r.stream.fromClient(encodeHushFrame({ id: 1, samples: 0 }, r.snapshot().last?.turn));
    await r.talk(STOP_ALONE_MS + 2_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
  });

  test('a tap cut that lands just before the bound (it names no turn): the waiting note carries the stop and wait, once', async () => {
    const r = await dropped();
    // The drop shows in a snapshot up to one tick (200 ms) after it settled: 400 ms short of the bound is safely before it.
    await r.talk(STOP_ALONE_MS - 400);
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }));
    await r.talk(10_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain('[cut after:');
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
  });

  test('a refused or failed send is tried again under the SAME id, and only the accepted one counts', async () => {
    let attempts = 0;
    const r = await dropped({
      send: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('mailbox down');
        return attempts === 2 ? { ok: false, code: 'send_refused' } : { ok: true };
      },
    });
    await r.talk(STOP_ALONE_MS + 30_000);
    expect(attempts).toBe(3);
    expect(new Set(r.sentIds).size).toBe(1);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
    await r.talk(60_000);
    expect(r.sent).toHaveLength(1);
  });

  test('a plain tap-cut note that went first does not settle the stop: the stop and wait still follows, once', async () => {
    const r = await dropped();
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }));
    await r.talk(STOP_ALONE_MS + 5_000);
    expect(r.sent).toHaveLength(2);
    expect(r.sentIds[0]).toMatch(/:heard:/u);
    expect(r.sent[0]).not.toContain(STOP_AND_WAIT);
    expect(r.sent[1]).toContain(STOP_AND_WAIT);
    await r.talk(30_000);
    expect(r.sent).toHaveLength(2);
  });

  test('once the stop and wait went (here by the cut that names it), nothing more is owed at the bound', async () => {
    const r = await dropped();
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, r.snapshot().last?.turn));
    await r.talk(STOP_ALONE_MS + 5_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sentIds[0]).toMatch(/:heard:/u);
  });

  test('a stream that ended, or a grant taken away, before the bound sends nothing', async () => {
    const ended = await dropped();
    ended.stream.close();
    await ended.talk(STOP_ALONE_MS + 1_000);
    expect(ended.sent).toEqual([]);
    let granted = true;
    const revoked = await dropped({ mayChat: () => granted });
    granted = false;
    await revoked.talk(STOP_ALONE_MS + 1_000);
    expect(revoked.sent).toEqual([]);
  });
});

/** A voice whose cosine to the caller (the fake print) is `score`. */
const scoring = (score: number): Float32Array => Float32Array.of(score, Math.sqrt(1 - score * score), 0, 0);
const asked = (r: Awaited<ReturnType<typeof rig>>) => r.logs.filter(each => each.message === 'voice.stream.bare_stop');

/** Locked on the caller (one owner turn), then the person or another voice says `said` for `ms` in `voice`, over a playing reply or not. */
const lockedThen = async (voice: Float32Array, said: string, ms: number, overReply: boolean) => {
  const fake = new FakeEmbedder();
  let heard = 'please check the build';
  const r = await rig({ speaker: fake, reply: spoken().reply, words: () => heard });
  r.start({ ...chat, reply: 'machine', speaker: 'on' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.sent).toHaveLength(1);
  await r.talk(16_000);
  heard = said;
  fake.voice = voice;
  if (overReply) {
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
  }
  await r.talk(ms, true);
  await r.talk(3_000);
  return r;
};
const STOPS = '[interrupted: the person stopped you and said nothing else.';

describe("B1/B2: only the caller's bare stop goes to the ferret, over the reply or not", () => {
  const cases = [400, 600].flatMap(ms =>
    ['Stop.', 'Wait.'].flatMap(said => [true, false].map(overReply => [ms, said, overReply] as const)),
  );
  test.each(cases)(
    'another voice saying %i ms of %p (over the reply: %p) is sent nowhere',
    async (ms, said, overReply) => {
      const r = await lockedThen(OTHER, said, ms, overReply);
      expect(r.sent).toHaveLength(1);
      await r.talk(STOP_ALONE_MS + 5_000);
      expect(r.sent).toHaveLength(1);
      expect(r.sentIds.filter(id => id.includes(':stop:'))).toEqual([]);
      // Over the reply it was dropped as the cut itself (a bare stop word), not some other way.
      const codes = r.logs.filter(each => each.message === 'voice.stream.dropped').map(each => each.fields?.code);
      if (overReply) expect(codes.at(-1)).toBe('stop_word');
    },
  );

  test.each([
    [0.45, true],
    [0.43, true],
    [0.42, true],
    [0.4, true],
    [0.399, false],
    [0.35, false],
    [0.32, false],
  ])('a short "Stop." scoring %f against the print: sent = %p, nothing playing', async (score, sends) => {
    const r = await lockedThen(scoring(score), 'Stop.', 600, false);
    expect(r.sent).toHaveLength(sends ? 2 : 1);
    if (sends) expect(r.sent[1]).toContain('[cut after: nothing] [interrupted: the person stopped you');
    expect(asked(r).map(each => each.fields?.sent)).toEqual([sends]);
  });

  test.each([
    [0.45, true],
    [0.43, true],
    [0.42, true],
    [0.4, true],
    [0.399, false],
    [0.35, false],
    [0.32, false],
  ])(
    'a "Stop." over the reply scoring %f against the print: the machine sends the stop and wait = %p',
    async (score, sends) => {
      const r = await lockedThen(scoring(score), 'Stop.', 600, true);
      await r.talk(STOP_ALONE_MS + 3_000);
      expect(r.sent.filter(each => each.includes(STOPS))).toHaveLength(sends ? 1 : 0);
      expect(r.sent.filter(each => each.includes('Stop.'))).toHaveLength(0);
      expect(asked(r).map(each => each.fields?.sent)).toEqual([sends]);
    },
  );

  test('the bare-stop log line carries numbers and codes, never a word', async () => {
    const r = await lockedThen(scoring(0.43), 'Stop.', 600, false);
    const [line] = asked(r);
    expect(Object.keys(line?.fields ?? {}).sort()).toEqual(['score', 'sent', 'stream', 'turn', 'verdict']);
    expect(line?.fields).toMatchObject({ stream: 'spk123', score: 0.43, verdict: 'unsure', sent: true });
    expect(JSON.stringify(line?.fields)).not.toMatch(/stop|wait/iu);
  });

  test("the caller's own stop over the reply that the page never cuts still goes once, with the lock on", async () => {
    const r = await lockedThen(CALLER, 'Stop.', 600, true);
    await r.talk(STOP_ALONE_MS + 3_000);
    expect(r.sent.filter(each => each.includes(STOPS))).toHaveLength(1);
  });
});

describe("B3: a cut that lands while the machine's own stop is in flight is not a second stop and wait", () => {
  test('a send in flight at the cut: exactly one "[interrupted:" message', async () => {
    const releases: (() => void)[] = [];
    const r = await rig({
      reply: spoken().reply,
      words: () => 'Stop.',
      send: () =>
        new Promise(resolve => {
          releases.push(() => resolve({ ok: true }));
        }),
    });
    r.start({ ...chat, reply: 'machine', speaker: 'off' });
    await r.talk(1_500);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    for (let at = 0; at < 6_000 && r.snapshot().last?.outcome !== 'dropped'; at += 40) await r.talk(40, at < 600);
    const turnNumber = r.snapshot().last?.turn;
    for (let at = 0; at < STOP_ALONE_MS + 2_000 && r.sentIds.length === 0; at += 40) await r.talk(40);
    expect(r.sentIds).toEqual([`spk123:stop:${turnNumber}`]);
    // The send is still in flight when the page's cut, naming the stop's turn, arrives.
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, turnNumber));
    await r.talk(1_000);
    for (const release of releases.splice(0)) release();
    await r.talk(10_000);
    for (const release of releases.splice(0)) release();
    await r.talk(10_000);
    expect(r.sent.filter(each => each.includes('[interrupted:'))).toHaveLength(1);
  });
});

describe("R1: cutting the reply AUDIO is always safe; stopping the ferret's WORK needs the lock to vouch", () => {
  /** Locked on the caller; `voice` says "Stop." over a playing reply; the moment it is dropped the page cuts the reply (a hush naming that turn). */
  const pageCuts = async (voice: Float32Array, options: { lock: boolean } = { lock: true }) => {
    const fake = new FakeEmbedder();
    let heard = 'please check the build';
    const r = await rig({ speaker: fake, reply: spoken().reply, words: () => heard });
    r.start({ ...chat, reply: 'machine', speaker: options.lock ? 'on' : 'off' });
    await r.talk(1_500);
    if (options.lock) {
      await turn(r, fake, CALLER);
      expect(r.sent).toHaveLength(1);
    }
    await r.talk(16_000);
    heard = 'Stop.';
    fake.voice = voice;
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    for (let at = 0; at < 6_000 && r.snapshot().last?.outcome !== 'dropped'; at += 40) await r.talk(40, at < 600);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, r.snapshot().last?.turn));
    await r.talk(STOP_ALONE_MS + 10_000);
    return r;
  };

  test.each([
    ['TV at 0.35', scoring(0.35)],
    ['TV at 0.32', scoring(0.32)],
    ['another voice (other)', OTHER],
  ])(
    '%s says "Stop." over the reply and the page cuts: ONE plain cut note, never a stop and wait',
    async (_name, voice) => {
      const r = await pageCuts(voice);
      const after = r.sent.slice(1);
      expect(after).toHaveLength(1);
      expect(after[0]).toContain('[cut after:');
      expect(after[0]).not.toContain('[interrupted:');
      // The tuning line says what went out: the lock did not vouch, so no stop and wait.
      expect(asked(r).map(each => each.fields?.sent)).toEqual([false]);
      expect(r.sent.filter(each => each.includes('[interrupted:'))).toEqual([]);
      expect(r.sentIds.filter(id => id.includes(':stop:'))).toEqual([]);
    },
  );

  test('the caller at 0.42 over the reply, the page cuts: exactly ONE stop and wait', async () => {
    const r = await pageCuts(scoring(0.42));
    expect(asked(r).map(each => each.fields?.sent)).toEqual([true]);
    expect(r.sent.filter(each => each.includes(STOPS))).toHaveLength(1);
    expect(r.sent).toHaveLength(2);
  });

  test('the lock off: a stop over the reply the page cuts for is ONE stop and wait, as before', async () => {
    const r = await pageCuts(CALLER, { lock: false });
    expect(r.sent.filter(each => each.includes(STOPS))).toHaveLength(1);
    expect(r.sent).toHaveLength(1);
  });
});
describe('the one rule', () => {
  test('stopIsCallers: no lock is the caller; other is not; unsure needs bareStopScore exactly', () => {
    expect(SPEAKER_THRESHOLDS.bareStopScore).toBe(0.4);
    expect(stopIsCallers(undefined, -1)).toBe(true);
    expect(stopIsCallers('other', 0.9)).toBe(false);
    expect(stopIsCallers('unsure', 0.4)).toBe(true);
    expect(stopIsCallers('unsure', 0.3999)).toBe(false);
    expect(stopIsCallers('unsure', 0.43)).toBe(true);
    expect(stopIsCallers('unsure', 0.35)).toBe(false);
    expect(stopIsCallers('unsure', 0.32)).toBe(false);
  });

  test("a lock that is not yet locked behaves as the base: a stop over the reply is the caller's and goes once", async () => {
    const fake = new FakeEmbedder();
    fake.voice = OTHER;
    const r = await rig({ speaker: fake, reply: spoken().reply, words: () => 'Stop.' });
    r.start({ ...chat, reply: 'machine', speaker: 'on' });
    await r.talk(1_500);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    for (let at = 0; at < 6_000 && r.snapshot().last?.outcome !== 'dropped'; at += 40) await r.talk(40, at < 600);
    await r.talk(STOP_ALONE_MS + 3_000);
    expect(r.sent.filter(each => each.includes(STOPS))).toHaveLength(1);
    expect(asked(r)).toEqual([]);
  });
});
