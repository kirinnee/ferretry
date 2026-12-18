import { describe, expect, test } from 'bun:test';
import { encodeHushFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { SPEAKER_THRESHOLDS } from '../../../daemon/lib/speaker/thresholds.ts';
import { STOP_ALONE_MS } from '../../../daemon/lib/stream/stop-alone.ts';
import { CALLER, OTHER, chat, rig, spoken, turn, FakeEmbedder } from '../../support/daemon/speaker-rig.ts';

/**
 * SPEAKER LOCK, END-TO-END REVIEW PART 1: another voice's short words are never SENT as the owner's turn, and another voice's
 * bare "Stop." never stops the ferret's WORK (it may still cut the reply's AUDIO). Cutting audio is always safe; stopping the work needs the lock to vouch.
 * The bar is `bareStopScore`: the enrolled voice's short stops scored 0.42-0.45, other voices topped at 0.35, a TV at 0.32.
 */

const LONG = 'x'.repeat(900);
const STOPS = '[interrupted: the person stopped you and said nothing else.';
/** A voice whose cosine to the caller (the fake print) is `score`. */
const scoring = (score: number): Float32Array => Float32Array.of(score, Math.sqrt(1 - score * score), 0, 0);

/** Locked on the caller (one owner turn), then `gapMs` of quiet, then the reply plays (or is hushed an instant before) and `voice` says `said` for `ms`. */
const lockedThen = async (
  voice: Float32Array,
  said: string,
  ms: number,
  where: 'over' | 'hushed' | 'idle',
  gapMs = 16_000,
) => {
  const fake = new FakeEmbedder();
  let heard = 'please check the build';
  const r = await rig({ speaker: fake, reply: spoken().reply, words: () => heard });
  r.start({ ...chat, reply: 'machine', speaker: 'on' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.sent).toHaveLength(1);
  await r.talk(gapMs);
  heard = said;
  fake.voice = voice;
  if (where !== 'idle') {
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    if (where === 'hushed') r.stream.fromClient(encodeHushFrame());
  }
  await r.talk(ms, true);
  await r.talk(3_000);
  return r;
};
const stops = (r: { sent: string[] }) => r.sent.filter(each => each.includes(STOPS));

describe("P0-1: another voice's short phrase is never sent as the owner's turn", () => {
  test.each([
    ['another voice', OTHER],
    ['a TV at 0.32', scoring(0.32)],
    ['a voice at 0.35', scoring(0.35)],
    ['a voice at 0.39', scoring(0.39)],
  ])('%s says "come on now" for 0.6 s over the playing reply: dropped, nothing sent', async (_name, voice) => {
    const r = await lockedThen(voice, 'come on now', 600, 'over');
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'speaker_unsure' });
    expect(r.sent).toHaveLength(1);
  });

  test.each([
    ['another voice', OTHER],
    ['a TV at 0.32', scoring(0.32)],
  ])('%s says "wait, what was that" just after the reply was hushed: dropped, nothing sent', async (_name, voice) => {
    const r = await lockedThen(voice, 'wait, what was that', 600, 'hushed');
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped' });
    expect(r.sent).toHaveLength(1);
    await r.talk(STOP_ALONE_MS + 5_000);
    expect(r.sent).toHaveLength(1);
  });

  test.each([
    ['a TV at 0.32', scoring(0.32)],
    ['a voice at 0.35', scoring(0.35)],
    ['a voice at 0.39', scoring(0.39)],
  ])(
    '%s says "come on now" over the reply 2 s after the owner finished (inside the short-turn grace): dropped, nothing sent',
    async (_name, voice) => {
      const r = await lockedThen(voice, 'come on now', 600, 'over', 2_000);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'speaker_unsure' });
      expect(r.sent).toHaveLength(1);
    },
  );

  test.each([
    ['a TV at 0.32', scoring(0.32)],
    ['a voice at 0.35', scoring(0.35)],
    ['a voice at 0.39', scoring(0.39)],
  ])(
    '%s says "wait, what was that" just after the reply was hushed, 2 s after the owner: dropped, nothing sent',
    async (_name, voice) => {
      const r = await lockedThen(voice, 'wait, what was that', 600, 'hushed', 2_000);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped' });
      expect(r.sent).toHaveLength(1);
    },
  );

  test('the caller (0.42) saying "come on now" over the reply 2 s after his own turn is still sent', async () => {
    const r = await lockedThen(scoring(0.42), 'come on now', 600, 'over', 2_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(r.sent).toHaveLength(2);
  });

  test('the caller (0.42) saying "Stop." over the reply 2 s after his own turn is still the stop', async () => {
    const r = await lockedThen(scoring(0.42), 'Stop.', 600, 'over', 2_000);
    await r.talk(STOP_ALONE_MS + 3_000);
    expect(stops(r)).toHaveLength(1);
    expect(r.sent).toHaveLength(2);
  });

  test('outside the reply, a short phrase of another voice 2 s after the owner (>= 0.30) is still sent: the declared GAP', async () => {
    const r = await lockedThen(scoring(0.35), 'come on now', 600, 'idle', 2_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
  });

  test('the caller (0.42) saying "come on now" over the reply is still sent', async () => {
    const r = await lockedThen(scoring(0.42), 'come on now', 600, 'over');
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(r.sent).toHaveLength(2);
  });

  test('the caller (0.42) saying "Stop." over the reply is still the stop: ONE stop and wait', async () => {
    const r = await lockedThen(scoring(0.42), 'Stop.', 600, 'over');
    await r.talk(STOP_ALONE_MS + 3_000);
    expect(stops(r)).toHaveLength(1);
    expect(r.sent).toHaveLength(2);
  });

  test('the bar is bareStopScore', () => {
    expect(SPEAKER_THRESHOLDS.bareStopScore).toBe(0.4);
  });
});

describe('P1-2: another voice\'s bare "Stop." may cut the audio but never stops the WORK', () => {
  test.each([
    ['a TV at 0.32', scoring(0.32)],
    ['a voice at 0.35', scoring(0.35)],
    ['another voice', OTHER],
  ])('%s says "Stop." just after the reply was hushed: dropped, no stop and wait', async (_name, voice) => {
    const r = await lockedThen(voice, 'Stop.', 600, 'hushed');
    await r.talk(STOP_ALONE_MS + 5_000);
    expect(r.snapshot().last?.outcome).toBe('dropped');
    expect(stops(r)).toEqual([]);
    expect(r.sent).toHaveLength(1);
  });

  test.each([
    ['a voice at 0.32', scoring(0.32)],
    ['a voice at 0.35', scoring(0.35)],
    ['a voice at 0.39', scoring(0.39)],
  ])('%s says "Stop." 2 s after the owner finished (the short-turn grace): no stop and wait', async (_name, voice) => {
    const r = await lockedThen(voice, 'Stop.', 600, 'idle', 2_000);
    await r.talk(STOP_ALONE_MS + 5_000);
    expect(stops(r)).toEqual([]);
    expect(r.sent).toHaveLength(1);
  });

  test('the caller (0.42) saying "Stop." just after the reply was hushed is still ONE stop and wait', async () => {
    const r = await lockedThen(scoring(0.42), 'Stop.', 600, 'hushed');
    await r.talk(STOP_ALONE_MS + 5_000);
    expect(stops(r)).toHaveLength(1);
    expect(r.sent).toHaveLength(2);
  });

  test('the caller (0.42) saying "Stop." 2 s after the owner is still ONE stop and wait', async () => {
    const r = await lockedThen(scoring(0.42), 'Stop.', 600, 'idle', 2_000);
    await r.talk(STOP_ALONE_MS + 5_000);
    expect(stops(r)).toHaveLength(1);
    expect(r.sent).toHaveLength(2);
  });
});

describe("P1-5: a held turn's send never clears a stop the machine still owes", () => {
  test('"So the thing is..." held over the reply, then "Stop.": exactly one stop and wait goes', async () => {
    let heard = 'So the thing is';
    const r = await rig({ reply: spoken().reply, words: () => heard });
    r.start({ ...chat, reply: 'machine', speaker: 'off' });
    await r.talk(1_500);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    await r.talk(1_200, true);
    await r.talk(1_200);
    heard = 'Stop.';
    await r.talk(600, true);
    await r.talk(STOP_ALONE_MS + 10_000);
    // the half sentence goes once as its own turn, and the stop reaches the ferret exactly once as the stop and wait
    expect(r.sent.filter(each => each.includes('So the thing is'))).toHaveLength(1);
    expect(stops(r)).toHaveLength(1);
    expect(r.sentIds.filter(id => id.includes(':stop:'))).toHaveLength(1);
  });
});

describe('P1-5b: the page cut that names the stop does not make the held send a stop either', () => {
  test('held, "Stop.", the page cuts for it: the held words go once and the stop and wait goes exactly once', async () => {
    let heard = 'So the thing is';
    const r = await rig({ reply: spoken().reply, words: () => heard });
    r.start({ ...chat, reply: 'machine', speaker: 'off' });
    await r.talk(1_500);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    await r.talk(1_200, true);
    await r.talk(1_200);
    heard = 'Stop.';
    for (let at = 0; at < 6_000 && r.snapshot().last?.code !== 'stop_word'; at += 40) await r.talk(40, at < 600);
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, r.snapshot().last?.turn));
    await r.talk(STOP_ALONE_MS + 10_000);
    expect(r.sent.filter(each => each.includes('So the thing is'))).toHaveLength(1);
    expect(stops(r)).toHaveLength(1);
  });
});

describe('P1-7: a turn whose last embed outruns the budget is judged on the windows already labelled', () => {
  /** Over a playing reply (the lock never ends such a turn early), the first window comes back and every embed after it never does. */
  const budget = async (voice: Float32Array, ms: number) => {
    const fake = new FakeEmbedder();
    const r = await rig({ speaker: fake, reply: spoken().reply, words: () => 'please check the build' });
    r.start({ ...chat, reply: 'machine', speaker: 'on' });
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    expect(r.sent).toHaveLength(1);
    await r.talk(16_000);
    fake.voice = voice;
    fake.hangFrom = fake.calls.length + 2;
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    await r.talk(ms, true);
    await r.talk(4_000);
    return r;
  };

  test('a TV turn with `other` windows in hand is dropped, not sent under load', async () => {
    const r = await budget(OTHER, 3_000);
    expect(r.logs.some(each => each.fields?.code === 'embed_failed')).toBe(true);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    expect(r.sent).toHaveLength(1);
  });

  test("the caller's turn with `me` windows in hand is still sent", async () => {
    const r = await budget(CALLER, 3_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(r.sent).toHaveLength(2);
  });

  test('no window in hand: the turn fails open and is sent', async () => {
    const fake = new FakeEmbedder();
    const r = await rig({ speaker: fake, reply: spoken().reply, words: () => 'please check the build' });
    r.start({ ...chat, reply: 'machine', speaker: 'on' });
    await r.talk(1_500);
    fake.hangFrom = fake.calls.length;
    await r.talk(1_000, true);
    await r.talk(4_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
  });
});
