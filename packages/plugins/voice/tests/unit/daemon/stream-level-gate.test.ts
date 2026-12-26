import { describe, expect, test } from 'bun:test';
import { encodeClaimFrame } from '../../../contract/index.ts';
import { chat, rig, spoken } from '../../support/daemon/speaker-rig.ts';

/**
 * THE LEVEL GATE on a stream (lori's order 2026-12-26): sound far softer than the person's own turns of this call (15 dB under the median
 * of the turns it sent) neither stops the answer nor becomes a message; its words are kept for "That was me". It judges no voice and runs
 * with the lock off. With nothing sent yet there is no limit. Levels are sample values: STRONG is a person at the microphone.
 */
const STRONG = { level: 30_000 };
const soft = (ratioDb: number) => ({ level: Math.round(30_000 * 10 ** (ratioDb / 20)) });
const off = { ...chat, reply: 'machine', speaker: 'off' } as const;

const call = async () => {
  const r = await rig({ reply: spoken().reply, words: () => 'please check the build', speechFloor: 300 });
  r.start(off);
  await r.talk(1_500);
  return r;
};
const finish = async (r: Awaited<ReturnType<typeof call>>, level: { readonly level: number }, ms = 3_000) => {
  await r.talk(ms, level);
  await r.talk(1_500);
};

describe('the level gate', () => {
  test('the first turn of a call is sent whatever its loudness: nothing of the person is ever held at the start', async () => {
    const r = await call();
    await finish(r, soft(-30));
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
  });

  test('a turn far softer than the person: nothing is sent, the chip code is too_quiet, and the snapshot calls it another voice while it is heard', async () => {
    const r = await call();
    await finish(r, STRONG);
    expect(r.sent).toHaveLength(1);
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

  test('"That was me" sends the words of a too-quiet turn, once, and the tapped turn counts as one of the person’s', async () => {
    const r = await call();
    await finish(r, STRONG);
    await finish(r, soft(-24));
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

  test('12 dB softer than the person is sent', async () => {
    const r = await call();
    await finish(r, STRONG);
    await finish(r, soft(-12));
    expect(r.sent).toHaveLength(2);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
  });

  test('a turn that begins soft and gets loud is sent whole, and the snapshot stops calling it another voice', async () => {
    const r = await call();
    await finish(r, STRONG);
    await r.talk(1_500, soft(-24));
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', verdict: 'other' });
    await r.talk(2_000, STRONG);
    expect(r.snapshot().speaker).toEqual({ lock: 'off' });
    await r.talk(1_500);
    expect(r.sent).toHaveLength(2);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
  });

  test('a soft sound that was the first thing sent does not hold the person back: the person is louder than it', async () => {
    const r = await call();
    await finish(r, soft(-24));
    expect(r.sent).toHaveLength(1);
    await finish(r, STRONG);
    expect(r.sent).toHaveLength(2);
  });

  test('a page that did not ask for the speaker key is never gated (older pages draw no chip)', async () => {
    const r = await rig({ reply: spoken().reply, words: () => 'please check the build', speechFloor: 300 });
    const { speaker: _speaker, ...plain } = off as Record<string, unknown>;
    r.start(plain);
    await r.talk(1_500);
    await finish(r, STRONG);
    await finish(r, soft(-24));
    expect(r.sent).toHaveLength(2);
  });
});
