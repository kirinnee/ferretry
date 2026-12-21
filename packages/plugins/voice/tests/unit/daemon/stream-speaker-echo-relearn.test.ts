import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { SpeakerGate } from '../../../daemon/lib/stream/speaker-gate.ts';
import type { SpeakerLock } from '../../../daemon/lib/speaker/lock.ts';
import type { StreamStart } from '../../../contract/index.ts';
import { SPEAKER_ASK_SENTENCE, encodeSpeakFrame, encodeSpeakerFrame } from '../../../contract/index.ts';
import { CALLER, FakeEmbedder, OTHER, THIRD, chat, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * SPEAKER LOCK, part 2 (e2e review P1-4, P1-6), on a stream: the reply's own echo teaches the lock nothing and asks nothing; and
 * while the lock learns AGAIN after "It's me", the voice just thrown away cannot stop the ferret's WORK (it may still cut the audio).
 */

const LONG = 'x'.repeat(900); // ~9 s of reply a line; three lines play through every turn below

/** A call with the machine's reply voice; `said` is what the engine writes for every turn. */
const call = async (said: () => string) => {
  const fake = new FakeEmbedder();
  const voice = spoken();
  const r = await rig({ speaker: fake, reply: voice.reply, words: said });
  r.start({ ...chat, reply: 'machine' });
  await r.talk(1_500);
  return { r, fake, voice };
};
const playReply = async (r: Awaited<ReturnType<typeof call>>['r'], id = 0, lines = 3) => {
  for (let line = 0; line < lines; line += 1)
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: id + line, text: LONG }));
  await r.talk(1_000);
};

describe('speaker lock: the reply’s echo is never enrolled (P1-4)', () => {
  test('a first utterance under 3 s, then a turn on the reply’s echo: the print is still the caller’s once learning completes', async () => {
    const { r, fake } = await call(() => 'the weight will change tomorrow');
    await turn(r, fake, CALLER, 1_800); // under enrolSeconds: still learning
    expect(r.snapshot().speaker?.lock).toBe('learning');
    await playReply(r, 0, 1);
    fake.voice = OTHER; // the machine's own voice heard back, over the reply
    await r.talk(3_000, true);
    await r.talk(1_500);
    expect(r.snapshot().speaker?.lock).toBe('learning'); // the echo's seconds were not counted
    // The reply is over; the caller speaks again: learning completes from THEIR voice.
    await r.talk(8_000);
    await turn(r, fake, CALLER, 4_000);
    expect(r.snapshot().speaker?.lock).toBe('locked');
    const before = r.sent.length;
    await turn(r, fake, OTHER, 3_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    expect(r.sent).toHaveLength(before);
  });

  test('locked: seconds of echo / another voice over the reply open no question; the same voice off the reply does', async () => {
    const { r, fake, voice } = await call(() => 'the weight will change tomorrow');
    await turn(r, fake, CALLER);
    expect(r.snapshot().speaker?.lock).toBe('locked');
    await playReply(r);
    for (let count = 0; count < 3; count += 1) {
      fake.voice = OTHER;
      await r.talk(3_000, true);
      await r.talk(1_500);
    }
    await r.talk(1_000);
    expect(r.snapshot().speaker?.ask).toBeUndefined();
    expect(voice.lines.join(' ')).not.toContain(SPEAKER_ASK_SENTENCE);
  });

  test('a real other voice NOT over the reply still asks', async () => {
    const { r, fake } = await call(() => 'the weight will change tomorrow');
    await turn(r, fake, CALLER);
    await turn(r, fake, OTHER, 3_000);
    await turn(r, fake, OTHER, 3_000);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', ask: 0 });
  });
});

describe('speaker lock: re-learning keeps the thrown voice from stopping the work (P1-6)', () => {
  /** The television's first host enrolled, its other host dropped, the person answers `me`; then a long reply plays. */
  const relearning = async (spotter?: { hit: { keyword: string; agoS: number } | undefined }) => {
    let said = (who: Float32Array): string =>
      who === THIRD ? 'tv host one' : who === OTHER ? 'tv host two' : 'owner words here';
    const fake = new FakeEmbedder();
    const voice = spoken();
    const port = {
      async feed() {
        const hit = spotter?.hit;
        if (spotter !== undefined) spotter.hit = undefined;
        return hit;
      },
      async reset() {},
      close() {},
    };
    const r = await rig({
      speaker: fake,
      reply: voice.reply,
      words: () => said(fake.voice),
      ...(spotter === undefined ? {} : { spotter: async () => port }),
    });
    r.start({ ...chat, reply: 'machine' });
    await r.talk(1_500);
    await turn(r, fake, THIRD);
    await turn(r, fake, OTHER, 3_000);
    await turn(r, fake, OTHER, 3_000);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', ask: 0 });
    await r.talk(1_000);
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
    await r.talk(1_000);
    expect(r.snapshot().speaker?.lock).toBe('learning');
    await playReply(r, 1);
    const stops = () => r.sent.filter((message, at) => at > 0 && !/tv host|owner words/u.test(message));
    return {
      r,
      fake,
      stops,
      saying: (text: string) => {
        said = () => text;
      },
    };
  };

  test('the thrown voice’s bare "Stop." over the reply: the audio may be cut, the work is not stopped (no stop-and-wait)', async () => {
    const { r, fake, saying } = await relearning();
    const before = r.sent.length;
    saying('Stop.');
    fake.voice = THIRD; // the voice thrown away
    await r.talk(600, true);
    await r.talk(4_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    expect(r.sent).toHaveLength(before);
  });

  test('the new caller’s "Stop." over the reply in the same re-learn: ONE stop-and-wait, sent once', async () => {
    const { r, fake, saying } = await relearning();
    const before = r.sent.length;
    saying('Stop.');
    fake.voice = CALLER;
    await r.talk(600, 'strong');
    await r.talk(4_000);
    expect(r.sent).toHaveLength(before + 1);
    await r.talk(6_000);
    expect(r.sent).toHaveLength(before + 1);
  });

  test('the spotter: a thrown voice’s "stop" heard as its turn opens stops nothing', async () => {
    const spotter = { hit: undefined as { keyword: string; agoS: number } | undefined };
    const { r, fake } = await relearning(spotter);
    const before = r.sent.length;
    fake.voice = THIRD;
    spotter.hit = { keyword: 'STOP', agoS: 0.04 };
    await r.talk(600, true);
    await r.talk(4_000);
    expect(r.logs.some(entry => entry.message === 'voice.stream.kws')).toBe(true); // the spotter did hear it
    expect(r.sent).toHaveLength(before);
  });

  test('the spotter: the new caller’s "Stop." still reaches the ferret exactly once', async () => {
    const spotter = { hit: undefined as { keyword: string; agoS: number } | undefined };
    const { r, fake, saying } = await relearning(spotter);
    const before = r.sent.length;
    saying('Stop.');
    fake.voice = CALLER;
    spotter.hit = { keyword: 'STOP', agoS: 0.04 };
    await r.talk(600, 'strong');
    await r.talk(4_000);
    expect(r.sent).toHaveLength(before + 1);
    await r.talk(6_000);
    expect(r.sent).toHaveLength(before + 1);
  });

  test('the spotter is off from the moment a print is thrown (it has no audio to score, so a keyword with no turn open cannot be vouched for), and on again for a first-time learner', () => {
    const gate = new SpeakerGate(
      { speaker: new FakeEmbedder(), clock: fixedClock(), streamId: 'gate', log: { info: () => undefined } },
      () => undefined,
      () => undefined,
    );
    gate.begin({
      t: 'start',
      v: 2,
      codec: 'opus',
      class: 'clean',
      purpose: 'chat',
      ferretId: 'f',
      session: 's',
      speaker: 'on',
    } as StreamStart);
    expect(gate.locked).toBe(false); // first-time learning: today's behaviour
    const lock = (gate as unknown as { lock: SpeakerLock }).lock;
    const tv = Float32Array.of(-1, 0, 0, 0);
    const host = Float32Array.of(0, 1, 0, 0);
    let at = 0;
    const hear = (embedding: Float32Array, count: number): void => {
      for (let each = 0; each < count; each += 1) {
        at += 750;
        lock.observe({ embedding, seconds: 0.75, atMs: at });
      }
    };
    hear(tv, 5);
    lock.judge({ hasMe: true, best: 1, seconds: 3, atMs: at, overReply: false, words: 'a' });
    expect(gate.locked).toBe(true);
    hear(host, 6);
    at += 1_000;
    expect(lock.judge({ hasMe: false, best: 0, seconds: 4.5, atMs: at, overReply: false, words: 'b' }).asked).toBe(0);
    expect(lock.answer(0, 'me', at)).toBe(true);
    expect(gate.locked).toBe(true); // learning again with a print thrown away
  });

  test('first-time learning is untouched: a stop with no thrown print is the caller’s (a lone first voice)', async () => {
    const { r, fake } = await call(() => 'Stop.');
    await playReply(r);
    fake.voice = CALLER;
    await r.talk(600, true);
    await r.talk(4_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    expect(r.sent).toHaveLength(1); // the stop and wait, once
  });
});
