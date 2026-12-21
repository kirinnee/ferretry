import { describe, expect, test } from 'bun:test';
import { encodeSpeakerFrame, WordsAssembler } from '../../../contract/index.ts';
import { type DraftState, draftOnSnapshot, draftOnWords, NO_DRAFTS } from '../../../app/lib/voice-mode/draft.ts';
import { CALLER, chat, FakeEmbedder, OTHER, rig, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * "IT'S ME" (RE-LEARN) LEAVES NOTHING OF THE OLD PRINT BEHIND (the final speaker-lock review, P0-3: the same shape as the held short
 * words #3813 fixed). A television enrolled first (here the fake print, `CALLER`), the owner (`OTHER`) is asked about twice and taps
 * "It's me": the print is thrown away. What the television had said under it is no longer anyone's: (a) a turn of the television still OPEN
 * at the tap kept the `me` labels of its windows and was sent as his; (b) an unfinished sentence of the television HELD at the tap was
 * joined to the first sentence he said after it. Both are dropped now, shown greyed as not sent; the sentence he says next goes alone.
 */

/** The television's print enrolled, the owner's voice asked about twice (`ask` 0), 16 s of quiet; the next words heard are `heard.text`. */
const asked = async () => {
  const fake = new FakeEmbedder();
  const heard = { text: 'please check the build' };
  const r = await rig({ speaker: fake, words: () => heard.text });
  r.start({ ...chat, speaker: 'on' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  await turn(r, fake, OTHER, 3_000);
  await turn(r, fake, OTHER, 3_000);
  expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', ask: 0 });
  await r.talk(16_000);
  return { r, fake, heard, before: r.sent.length };
};
const itsMe = (r: Awaited<ReturnType<typeof asked>>['r']): void =>
  r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));

/** Every frame folded the way the app folds it: what the page shows, greyed or live. */
function drafts(r: Awaited<ReturnType<typeof asked>>['r']): DraftState['drafts'] {
  let state = NO_DRAFTS;
  const assembler = new WordsAssembler();
  for (const snapshot of r.snapshots()) {
    state = draftOnSnapshot(state, snapshot);
    const whole = snapshot.words === undefined ? undefined : assembler.accept(snapshot.words);
    if (whole !== undefined) state = draftOnWords(state, { turn: whole.turn, text: whole.text, final: whole.final });
  }
  return state.drafts;
}

describe('(a) a turn of the old voice open at the tap', () => {
  test('is dropped, never sent as his, and the page shows it greyed', async () => {
    const { r, fake, heard, before } = await asked();
    heard.text = 'the weather tonight is rain';
    fake.voice = CALLER; // the television: under the old print it was labelled `me`
    await r.talk(3_000, true);
    expect(r.snapshot().speaker?.verdict).toBe('me'); // the page treats the open turn as the caller's until the tap
    itsMe(r);
    await r.talk(200, true);
    expect(r.snapshot().speaker?.verdict).toBe('other'); // and as another voice's from it (it no longer cuts or interrupts for it)
    await r.talk(3_000);
    expect(r.sent.slice(before)).toEqual([]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped' });
    expect(drafts(r).find(draft => draft.text === 'the weather tonight is rain')).toMatchObject({
      final: true,
      notSent: expect.any(String),
    });
  });

  test('and what he says right after the tap is learned and sent on its own', async () => {
    const { r, fake, heard, before } = await asked();
    heard.text = 'the weather tonight is rain';
    fake.voice = CALLER;
    await r.talk(3_000, true);
    itsMe(r);
    await r.talk(400);
    heard.text = 'we ship it today';
    await turn(r, fake, OTHER, 4_000, 'strong');
    await r.talk(1_500);
    expect(r.sent.slice(before)).toHaveLength(1);
    expect(r.sent[before]).toContain('we ship it today');
    expect(r.sent[before]).not.toContain('weather');
  });
});

describe('(b) an unfinished sentence of the old voice held at the tap', () => {
  test('is dropped greyed and never joined to his next sentence', async () => {
    const { r, fake, heard, before } = await asked();
    heard.text = 'the weather tonight is'; // ends in "is": held for the rest of the sentence
    fake.voice = CALLER;
    await r.talk(3_000, true);
    await r.talk(1_400);
    expect(r.sent).toHaveLength(before); // held, not sent
    itsMe(r);
    await r.talk(400);
    expect(drafts(r).find(draft => draft.text === 'the weather tonight is')).toMatchObject({
      final: true,
      notSent: expect.any(String),
    });
    heard.text = 'we ship it today';
    await turn(r, fake, OTHER, 4_000, 'strong');
    await r.talk(8_000);
    expect(r.sent.slice(before)).toHaveLength(1);
    expect(r.sent[before]).toContain('we ship it today');
    expect(r.sent[before]).not.toContain('weather');
  });
});
