import { describe, expect, test } from 'bun:test';
import { encodeClaimFrame } from '../../../contract/index.ts';
import { CALLER, OTHER, chat, rig, turn, FakeEmbedder, type Rig } from '../../support/daemon/speaker-rig.ts';

/**
 * V2 (owner, 2026-12-17: 'the "too short" doesn't mean don't send, it means hold, and wait for a longer sentence'): a turn the
 * speaker lock cannot judge because it is short, but whose voice scores as the caller's (`bareStopScore`, 0.40), is HELD. Nothing is
 * sent; the next turn (within the hold) is judged on the evidence of both and the words go as ONE message. Nothing follows: they
 * stay unsent, visible and claimable ("That was me"). Another voice's words never ride along (a confident other voice is dropped as
 * before, never held), and a bare stop is never held.
 */

const STOPS = '[interrupted: the person stopped you and said nothing else.';
/** A voice whose cosine to the caller (the fake print) is `score`. */
const scoring = (score: number): Float32Array => Float32Array.of(score, Math.sqrt(1 - score * score), 0, 0);
const CALLERISH = scoring(0.43); // a short phrase of the caller's: a little under `shortStrongScore`, over `bareStopScore`

/** A call locked on the caller (one sent turn), then 16 s of quiet (past the short-turn grace). */
async function locked() {
  const fake = new FakeEmbedder();
  let heard = 'please check the build';
  const r = await rig({ speaker: fake, words: () => heard });
  r.start({ ...chat, speaker: 'on' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.sent).toHaveLength(1);
  await r.talk(16_000);
  /** `voice` says `words` for `ms` (no pause after). */
  const say = async (voice: Float32Array, words: string, ms: number): Promise<void> => {
    fake.voice = voice;
    heard = words;
    await r.talk(ms, true);
  };
  return { r, fake, say };
}
const stops = (r: Rig) => r.sent.filter(each => each.includes(STOPS));
const claim = (r: Rig, turnNumber: number): void =>
  r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: turnNumber }));

describe('V2: a too-short turn that scores as the caller is held, and joined with the next turn', () => {
  test("a short turn, then the caller's longer turn within the hold: ONE message with both", async () => {
    const { r, say } = await locked();
    await say(CALLERISH, 'okay so', 600);
    await r.talk(1_200); // the turn ends: held, nothing sent
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().last?.outcome).not.toBe('dropped');
    await say(CALLER, 'we ship it today', 3_000);
    await r.talk(1_500);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('okay so');
    expect(r.sent[1]).toContain('we ship it today');
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
  });

  test('two short turns with a strong caller score are sent as one message', async () => {
    const { r, say } = await locked();
    await say(CALLERISH, 'okay so', 600);
    await r.talk(1_200);
    await say(scoring(0.46), 'ship it', 600);
    await r.talk(1_500);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('okay so');
    expect(r.sent[1]).toContain('ship it');
  });

  test('a short turn and then silence: nothing is sent, the words stay (dropped, too short to tell), and "That was me" sends them', async () => {
    const { r, say } = await locked();
    await say(CALLERISH, 'okay so', 600);
    await r.talk(1_200);
    await r.talk(6_000); // the hold runs out
    expect(r.sent).toHaveLength(1);
    const last = r.snapshot().last;
    expect(last).toMatchObject({ outcome: 'dropped', code: 'speaker_unsure' });
    claim(r, last?.turn ?? -1);
    await r.talk(400);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('okay so');
    expect(r.sendIds[1]).toBe(`spk123:${last?.turn}`);
  });

  test('the held words are not sent when the stream ends first, and not offered back to be sent', async () => {
    const { r, say } = await locked();
    await say(CALLERISH, 'okay so', 600);
    await r.talk(1_200);
    r.stream.fromClient(JSON.stringify({ t: 'end' }));
    await r.talk(500);
    expect(r.sent).toHaveLength(1);
  });
});

describe("V2: another voice's words never ride into the owner's turn", () => {
  test.each([0.4, 0.42, 0.44])('a held lookalike at %s cannot bypass stage two on its next long turn', async score => {
    const { r, say } = await locked();
    await say(scoring(score), 'and now', 600);
    await r.talk(1_200);
    expect(r.sent).toHaveLength(1);
    await say(scoring(0.44), 'the weather tonight is cold and wet', 3_500);
    await r.talk(1_500);
    expect(r.snapshots().some(each => each.last?.outcome === 'dropped' && each.last.code === 'other_speaker')).toBe(
      true,
    );
    expect(r.sent).toHaveLength(1);
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
  });

  test('two weak 0.41 blips stay unsent even when their combined duration exceeds one second', async () => {
    const { r, say } = await locked();
    await say(scoring(0.41), 'and now', 600);
    await r.talk(1_200);
    await say(scoring(0.41), 'buy now', 600);
    await r.talk(1_500);
    expect(r.sent).toHaveLength(1);
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
  });

  test.each([
    ['another voice (0.00)', OTHER],
    ['a TV at 0.20', scoring(0.2)],
    ['a voice at 0.35', scoring(0.35)],
    ['a voice at 0.39', scoring(0.39)],
  ])(
    "%s's short phrase is dropped, not held: the caller's next turn goes alone, with only the caller's words",
    async (_name, voice) => {
      const { r, say } = await locked();
      await say(voice, 'buy now friend', 600);
      await r.talk(1_200);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'speaker_unsure' }); // dropped at once: not waiting
      await say(CALLER, 'we ship it today', 3_000);
      await r.talk(1_500);
      expect(r.sent).toHaveLength(2);
      expect(r.sent[1]).toContain('we ship it today');
      expect(r.sent[1]).not.toContain('buy now');
    },
  );

  test("a held short phrase of the caller's and then another voice's long turn: the other voice's words are dropped and never joined", async () => {
    const { r, say } = await locked();
    await say(CALLERISH, 'okay so', 600);
    await r.talk(1_200);
    await say(OTHER, 'buy now friend', 3_000);
    await r.talk(1_500);
    expect(r.snapshots().some(each => each.last?.code === 'other_speaker')).toBe(true);
    expect(r.sent).toHaveLength(1);
    await r.talk(6_000); // nothing carried the held words: they stay unsent, and nothing of the other voice went with them
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'speaker_unsure' });
  });

  test("a short phrase of another voice that comes after the held one does not join it, and the caller's words alone are sent when they follow", async () => {
    const { r, say } = await locked();
    await say(CALLERISH, 'okay so', 600);
    await r.talk(1_200);
    await say(scoring(0.32), 'buy now', 600);
    await r.talk(1_200);
    expect(r.sent).toHaveLength(1);
    await say(CALLER, 'we ship it today', 3_000);
    await r.talk(1_500);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).not.toContain('buy now');
    expect(r.sent[1]).toContain('we ship it today');
  });
});

describe('V2: a bare stop is never held', () => {
  test('"Stop." in the caller\'s voice outside the reply acts at once: exactly one stop-and-wait', async () => {
    const { r, say } = await locked();
    await say(CALLERISH, 'Stop.', 600);
    await r.talk(1_500);
    expect(stops(r)).toHaveLength(1);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    await r.talk(6_000);
    expect(stops(r)).toHaveLength(1);
  });

  test('"Stop." in a voice that does not score as the caller is dropped at once, never held and never sent', async () => {
    const { r, say } = await locked();
    await say(scoring(0.32), 'Stop.', 600);
    await r.talk(1_500);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'speaker_unsure' });
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
  });

  test('"Stop." after a held short phrase: the stop acts once on its own, the held words are not joined to it and stay unsent', async () => {
    const { r, say } = await locked();
    await say(CALLERISH, 'okay so', 600);
    await r.talk(1_200);
    await say(CALLERISH, 'Stop.', 600);
    await r.talk(1_500);
    expect(stops(r)).toHaveLength(1);
    expect(r.sent.some(each => each.includes('okay so'))).toBe(false);
    await r.talk(6_000);
    expect(stops(r)).toHaveLength(1);
    expect(r.sent.some(each => each.includes('okay so'))).toBe(false);
  });
});
