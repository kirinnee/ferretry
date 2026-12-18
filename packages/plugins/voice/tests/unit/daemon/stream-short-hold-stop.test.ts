import { describe, expect, test } from 'bun:test';
import { encodeSpeakFrame, WordsAssembler } from '../../../contract/index.ts';
import { type DraftState, draftOnSnapshot, draftOnWords, NO_DRAFTS } from '../../../app/lib/voice-mode/draft.ts';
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

/** Every frame the daemon sent, folded the way the app folds it: the snapshot first, then the words it carries. */
function fold(r: Awaited<ReturnType<typeof locked>>['r']): DraftState {
  let state = NO_DRAFTS;
  const assembler = new WordsAssembler();
  for (const snapshot of r.snapshots()) {
    state = draftOnSnapshot(state, snapshot);
    const whole = snapshot.words === undefined ? undefined : assembler.accept(snapshot.words);
    if (whole !== undefined) state = draftOnWords(state, { turn: whole.turn, text: whole.text, final: whole.final });
  }
  return state;
}

describe('round 3: what the page shows after the caller\'s own "Stop." over the reply', () => {
  test('the expired held words stay ONE greyed claimable bubble, never a live "Not sent yet" again', async () => {
    const { r, say } = await locked(true);
    await say(CALLERISH, 'okay so', 600);
    await r.talk(1_200);
    await say(CALLER, 'Stop.', 600);
    await r.talk(4_000);
    await r.talk(8_000);
    const drafts = fold(r).drafts;
    expect(drafts.filter(draft => draft.held === true)).toEqual([]);
    expect(drafts.find(draft => draft.text === 'okay so')).toMatchObject({ final: true, notSent: 'speaker_unsure' });
    // The page still hears the stop turn's own words (interim: they drive the barge and the machine arms the stop). KNOWN GAP, declared:
    // `expireShort(false)` overwrites the pending words with the held turn's, so the stop turn's FINAL words never reach the page.
    const heard = r.snapshots().flatMap(snapshot => (snapshot.words === undefined ? [] : [snapshot.words.text]));
    expect(heard).toContain('Stop.');
  });
});

describe("round 4: another voice speaks between the held words and the caller's Stop over the reply", () => {
  test('the expired held words are ONE greyed claimable bubble in the app, never a live "Not sent yet"; one stop; "okay so" never sent', async () => {
    const { r, say } = await locked(true);
    await say(CALLERISH, 'okay so', 600);
    await r.talk(1_200);
    await say(scoring(0.32), 'buy now', 600);
    await r.talk(800);
    await say(CALLER, 'Stop.', 600);
    await r.talk(4_000);
    await r.talk(8_000);
    const drafts = fold(r).drafts;
    expect(drafts.filter(draft => draft.held === true)).toEqual([]);
    expect(drafts.find(draft => draft.text === 'okay so')).toMatchObject({ final: true, notSent: 'speaker_unsure' });
    expect(drafts.find(draft => draft.text === 'buy now')).toMatchObject({ notSent: 'speaker_unsure' });
    expect(r.sent.filter(each => each.includes(STOPS))).toHaveLength(1);
    expect(r.sent.some(each => each.includes('okay so'))).toBe(false);
  });
});
