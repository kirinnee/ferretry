import { describe, expect, test } from 'bun:test';
import { encodeSpeakFrame } from '../../../contract/index.ts';
import { CALLER, chat, rig, spoken, turn, FakeEmbedder } from '../../support/daemon/speaker-rig.ts';

/**
 * Round 2 (PR 3628, blocker 1): a bare "Stop." that the speaker lock REJECTS (another voice) never expires the caller's held
 * words. Only a stop the lock vouches for as the caller's drops them (and that stop still goes exactly once). Both paths: no reply
 * playing (idle), and said over the reply.
 */

const STOPS = '[interrupted: the person stopped you and said nothing else.';
const LONG = 'x'.repeat(900);
const scoring = (score: number): Float32Array => Float32Array.of(score, Math.sqrt(1 - score * score), 0, 0);
const CALLERISH = scoring(0.43);

/** Locked on the caller (one sent turn), then quiet; `over`: a long reply starts playing before the held phrase. */
async function locked(over: boolean) {
  const fake = new FakeEmbedder();
  let heard = 'please check the build';
  const r = await rig({ speaker: fake, reply: spoken().reply, words: () => heard });
  r.start({ ...chat, reply: 'machine', speaker: 'on' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.sent).toHaveLength(1);
  await r.talk(16_000);
  if (over) {
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
  }
  const say = async (voice: Float32Array, words: string, ms: number): Promise<void> => {
    fake.voice = voice;
    heard = words;
    await r.talk(ms, true);
  };
  return { r, say };
}

describe.each([
  ['idle', false],
  ['over the reply', true],
])('a rejected other voice\'s "Stop." (%s) keeps the caller\'s held words', (_name, over) => {
  test.each([0.32, 0.0])(
    'voice at %f: the caller carries on and the held words go with their next turn, once',
    async score => {
      const { r, say } = await locked(over);
      await say(CALLERISH, 'okay so', 600);
      await r.talk(1_200);
      expect(r.sent).toHaveLength(1);
      await say(scoring(score), 'Stop.', 600);
      await r.talk(1_200);
      expect(r.sent.filter(each => each.includes(STOPS))).toHaveLength(0);
      await say(CALLER, 'we ship it today', 3_000);
      await r.talk(2_500);
      expect(r.sent).toHaveLength(2);
      expect(r.sent[1]).toContain('okay so');
      expect(r.sent[1]).toContain('we ship it today');
      expect(r.sent[1]).not.toContain('Stop');
    },
  );
});

describe('the caller\'s own "Stop." after held words (over the reply): one stop-and-wait, the held words never joined to it', () => {
  test('exactly one stop and wait', async () => {
    const { r, say } = await locked(true);
    await say(CALLERISH, 'okay so', 600);
    await r.talk(1_200);
    await say(CALLER, 'Stop.', 600);
    await r.talk(4_000);
    await r.talk(8_000);
    expect(r.sent.filter(each => each.includes(STOPS))).toHaveLength(1);
    expect(r.sent.some(each => each.includes('okay so'))).toBe(false);
  });
});
