import { describe, expect, test } from 'bun:test';
import type { LiveDraft } from '../../../app/lib/voice-mode/draft.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';

/**
 * WORDS SAID JUST BEFORE THE CALL ENDS never vanish in silence (jazmyn's must, 2026-12-26). The store's `end` reads the call's live
 * drafts, so the End button, another ferret's page and a lost machine all say the same thing:
 *   - words with no send id that the machine still holds, or has not finished: "Your last words were not sent."
 *   - words the machine called final and is sending at this moment: "Your last words may not have been sent."
 *   - words with a send id, a greyed other-voice draft, an empty draft: nothing.
 */
const NOT_SENT = 'Your last words were not sent.';
const MAY_NOT = 'Your last words may not have been sent.';

const call = (drafts: readonly LiveDraft[]) => {
  const store = createVoiceModeStore();
  store.start('ferret-1', 'desk');
  store.setDrafts('ferret-1', drafts);
  return store;
};
const draft = (patch: Partial<LiveDraft> = {}): LiveDraft => ({
  turn: 1,
  text: 'run the tests again',
  final: false,
  ...patch,
});

describe('ending a call says what happened to the last words', () => {
  test('(a) an open draft with words, the call ends: "not sent"', () => {
    const store = call([draft()]);
    store.end('ferret-1');
    expect(store.get('ferret-1')).toMatchObject({ active: false, notice: NOT_SENT });
  });

  test('(a2) words the machine holds ("not sent yet") are not sent either', () => {
    const store = call([draft({ final: true, held: true })]);
    store.end('ferret-1');
    expect(store.get('ferret-1').notice).toBe(NOT_SENT);
  });

  test('(b) a draft that has its send id: the message is on its way and the call ends in silence', () => {
    const store = call([draft({ final: true, sendId: 'vm-1-1' })]);
    store.end('ferret-1');
    expect(store.get('ferret-1')).toMatchObject({ active: false, notice: null });
  });

  test('(c) final with no send id yet (being sent at this moment): "may not have been sent"', () => {
    const store = call([draft({ final: true })]);
    store.end('ferret-1');
    expect(store.get('ferret-1').notice).toBe(MAY_NOT);
  });

  test('(d) the End button with an open draft says it too, and a draft with no words or a greyed other voice says nothing', () => {
    const store = call([draft({ text: '' }), draft({ turn: 2, notSent: 'other_speaker' as never })]);
    store.end('ferret-1');
    expect(store.get('ferret-1').notice).toBeNull();
    const open = call([draft({ text: 'and then the build' })]);
    open.end('ferret-1');
    expect(open.get('ferret-1').notice).toBe(NOT_SENT);
  });

  test('both kinds at once say "not sent" (the worse one); an earlier send id does not hide an open draft', () => {
    const store = call([
      draft({ turn: 1, final: true, sendId: 'vm-1-1' }),
      draft({ turn: 2, final: true }),
      draft({ turn: 3 }),
    ]);
    store.end('ferret-1');
    expect(store.get('ferret-1').notice).toBe(NOT_SENT);
  });

  test('a sentence the caller gives stands first, and the last words come after it; with no words in doubt it is alone', () => {
    const store = call([draft()]);
    store.end('ferret-1', 'The machine closed the call.');
    expect(store.get('ferret-1').notice).toBe(`The machine closed the call. ${NOT_SENT}`);
    const sending = call([draft({ final: true })]);
    sending.end('ferret-1', 'This ferret is stopped.');
    expect(sending.get('ferret-1').notice).toBe(`This ferret is stopped. ${MAY_NOT}`);
    const quiet = call([draft({ final: true, sendId: 'vm-1-1' })]);
    quiet.end('ferret-1', 'Something else.');
    expect(quiet.get('ferret-1').notice).toBe('Something else.');
  });
});
