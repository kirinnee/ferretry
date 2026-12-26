import { describe, expect, test } from 'bun:test';
import { encodeClaimFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { chat, rig, spoken } from '../../support/daemon/speaker-rig.ts';

/**
 * THE LEVEL GATE on a stream (lori's order 2026-12-26, with jazmyn's three musts): a turn far softer than the person's own turns of this
 * call (15 dB under the median of the turns it sent, by their loudest 200 ms) that BEGAN OVER AN ANSWER neither stops the answer nor
 * becomes a message; its words are kept for "That was me". In silence the person is always heard (a TV is then heard too, as today), never
 * two turns in a row are held, a stop word is never held, and with nothing sent yet there is no limit. It judges no voice and runs with
 * the lock off. Levels are sample values: STRONG is a person at the microphone.
 */
const STRONG = { level: 30_000 };
const soft = (ratioDb: number) => ({ level: Math.round(30_000 * 10 ** (ratioDb / 20)) });
const off = { ...chat, reply: 'machine', speaker: 'off' } as const;
const LONG = 'x'.repeat(900);

type Call = Awaited<ReturnType<typeof call>>;
const call = async (words = 'please check the build') => {
  const heard = { text: words };
  const r = await rig({ reply: spoken().reply, words: () => heard.text, speechFloor: 300 });
  r.start(off);
  await r.talk(1_500);
  return Object.assign(r, {
    say: (text: string): void => {
      heard.text = text;
    },
  });
};
/** A turn in silence: it talks, then the pause that ends it. */
const inSilence = async (r: Call, level: { readonly level: number }, ms = 3_000) => {
  await r.talk(ms, level);
  await r.talk(1_500);
};
/** The answer is playing (it is long: it plays through every turn of the test); the turn talks over it, then the pause. */
const answer = async (r: Call) => {
  r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
  await r.talk(1_000);
};
const overAnswer = async (r: Call, level: { readonly level: number }, ms = 3_000) => {
  await r.talk(ms, level);
  await r.talk(1_500);
};

describe('the level gate', () => {
  test('the first turn of a call is sent whatever its loudness: nothing of the person is ever held at the start', async () => {
    const r = await call();
    await answer(r);
    await overAnswer(r, soft(-30));
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
  });

  test('IN SILENCE the person is always heard: a turn 24 dB softer (they moved away from the phone) is sent, and so is the next', async () => {
    const r = await call();
    await inSilence(r, STRONG);
    await inSilence(r, soft(-24));
    await inSilence(r, soft(-24));
    expect(r.sent).toHaveLength(3);
  });

  test('over an answer, a turn far softer than the person: not sent, code too_quiet, and the snapshot calls it another voice while it is heard', async () => {
    const r = await call();
    await inSilence(r, STRONG);
    await answer(r);
    await r.talk(2_000, soft(-24));
    const hearing = r.snapshot();
    expect(hearing.state).toBe('hearing');
    expect(hearing.speaker).toMatchObject({ lock: 'locked', verdict: 'other' });
    await r.talk(1_500);
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'too_quiet' });
    expect(
      r.logs.some(entry => entry.message === 'voice.stream.level_gate' && entry.fields?.softerDb !== undefined),
    ).toBe(true);
  });

  test('NEVER TWO IN A ROW: the turn after a held one is sent, and counts as the reference', async () => {
    const r = await call();
    await inSilence(r, STRONG);
    await answer(r);
    await overAnswer(r, soft(-24));
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'too_quiet' });
    await overAnswer(r, soft(-24));
    expect(r.sent).toHaveLength(2);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
  });

  test('"That was me" sends the words of a too-quiet turn, once', async () => {
    const r = await call();
    await inSilence(r, STRONG);
    await answer(r);
    await overAnswer(r, soft(-24));
    const quietTurn = r.snapshot().turn;
    expect(r.sent).toHaveLength(1);
    r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: quietTurn }));
    await r.talk(600);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('please check the build');
    r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: quietTurn }));
    await r.talk(600);
    expect(r.sent).toHaveLength(2);
  });

  test('12 dB softer than the person, over an answer, is sent', async () => {
    const r = await call();
    await inSilence(r, STRONG);
    await answer(r);
    await overAnswer(r, soft(-12));
    expect(r.sent).toHaveLength(2);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
  });

  test('a turn over an answer that begins soft and gets loud is sent whole, and the snapshot stops calling it another voice', async () => {
    const r = await call();
    await inSilence(r, STRONG);
    await answer(r);
    await r.talk(1_500, soft(-24));
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', verdict: 'other' });
    await r.talk(2_000, STRONG);
    expect(r.snapshot().speaker).toEqual({ lock: 'off' });
    await r.talk(1_500);
    expect(r.sent).toHaveLength(2);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
  });

  test('a soft turn that was the first thing sent does not hold the person back: the person is louder than it', async () => {
    const r = await call();
    await inSilence(r, soft(-24));
    await answer(r);
    await overAnswer(r, STRONG);
    expect(r.sent).toHaveLength(2);
  });

  test('a short word 6 dB softer after a loud sentence is sent: 200 ms of sound is judged by its own loudest moment', async () => {
    const r = await call();
    await inSilence(r, STRONG);
    await answer(r);
    r.say('please check the build');
    await overAnswer(r, soft(-6), 480);
    expect(r.sent).toHaveLength(2);
  });

  test('a stop word is never held by loudness: it is not called another voice while it is said, even 24 dB softer', async () => {
    const r = await call();
    await inSilence(r, STRONG);
    await answer(r);
    r.say('stop');
    await r.talk(1_500, soft(-24));
    expect(r.snapshot().speaker).toEqual({ lock: 'off' });
    await r.talk(1_500);
    expect(r.snapshot().last?.code).not.toBe('too_quiet');
  });

  test('a page that did not ask for the speaker key is never gated (older pages draw no chip)', async () => {
    const r = await rig({ reply: spoken().reply, words: () => 'please check the build', speechFloor: 300 });
    const { speaker: _speaker, ...plain } = off as Record<string, unknown>;
    r.start(plain);
    await r.talk(1_500);
    await inSilence(r as unknown as Call, STRONG);
    await answer(r as unknown as Call);
    await overAnswer(r as unknown as Call, soft(-24));
    expect(r.sent).toHaveLength(2);
  });
});
