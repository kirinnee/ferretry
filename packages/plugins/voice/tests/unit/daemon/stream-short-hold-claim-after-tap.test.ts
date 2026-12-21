import { describe, expect, test } from 'bun:test';
import { encodeClaimFrame, encodeSpeakerFrame } from '../../../contract/index.ts';
import { CALLER, chat, FakeEmbedder, OTHER, rig, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * "THAT WAS ME" ON SHORT WORDS "IT'S ME" DROPPED STAYS CLAIMABLE (the final speaker-lock review, P2-2). A too-short turn that scores as the
 * caller's is held (V2); "It's me" throws the print away and drops the held words (greyed, unsent). The gate cleared the held evidence
 * on the tap BEFORE the stream kept those words as a dropped turn, so a claim on them answered `claim_expired` at once. They are kept like
 * any dropped turn's, for the normal claim window.
 */

const scoring = (score: number): Float32Array => Float32Array.of(score, Math.sqrt(1 - score * score), 0, 0);

const held = async () => {
  const fake = new FakeEmbedder();
  let heard = 'please check the build';
  const r = await rig({ speaker: fake, words: () => heard });
  r.start({ ...chat, speaker: 'on' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  await turn(r, fake, OTHER, 3_000);
  await turn(r, fake, OTHER, 3_000);
  await r.talk(16_000);
  fake.voice = scoring(0.43);
  heard = 'okay so';
  await r.talk(600, true);
  await r.talk(1_200);
  const turnNumber = r.snapshot().turn;
  r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
  await r.talk(400);
  return { r, turnNumber };
};

describe('"That was me" on short held words the tap dropped', () => {
  test('the claim sends them, once, under the turn’s own send id', async () => {
    const { r, turnNumber } = await held();
    expect(r.sent).toHaveLength(1);
    r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: turnNumber }));
    await r.talk(600);
    expect(r.snapshot().speaker?.claims).toEqual([
      { turn: turnNumber, outcome: 'sent', sendId: `spk123:${turnNumber}` },
    ]);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('okay so');
    expect(r.sendIds[1]).toBe(`spk123:${turnNumber}`);
  });
});
