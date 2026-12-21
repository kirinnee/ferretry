import { afterEach, describe, expect, test } from 'bun:test';
import type { StreamSnapshot } from '../../../contract/index.ts';
import { LiveDraftBubbles } from '../../../app/components/live-draft.tsx';
import { RejectedChips } from '../../../app/features/speaker-lock/rejected-chips.tsx';
import {
  type DraftState,
  type LiveDraft,
  draftOnSnapshot,
  draftOnWords,
  NO_DRAFTS,
} from '../../../app/lib/voice-mode/draft.ts';
import { type Mounted, mount } from '../../support/app/dom.ts';

/**
 * V3 (owner, 2026-12-17: "the 'holding' side on the mobile device kinda stack up very quickly, instead of holding there, why not
 * you make it like a 'message' that has not been sent?"): words the machine holds (an unfinished sentence, or a turn too short to
 * tell) are ONE draft-like "not sent yet" bubble that GROWS as more words join. It becomes the normal sent message when it goes,
 * and when it runs out unsent it stays ONE greyed bubble with its reason. Never a stack of chips, one per fragment.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NONCE = 'eeeeeeeeeeeeeeee';
const snap = (patch: Partial<StreamSnapshot>): StreamSnapshot => ({
  v: 2,
  state: 'listening',
  nonce: NONCE,
  turn: 0,
  ...patch,
});
const hearing = (turn: number) => snap({ state: 'hearing', turn });
const listening = (turn: number, patch: Partial<StreamSnapshot> = {}) => snap({ state: 'listening', turn, ...patch });

/** The machine hears turn `turn` say `text`, and the pause ends it unsent (held). */
const held = (state: DraftState, turn: number, text: string): DraftState => {
  let next = draftOnSnapshot(state, hearing(turn));
  next = draftOnWords(next, { turn, text, final: false });
  next = draftOnSnapshot(next, snap({ state: 'working', turn }));
  next = draftOnWords(next, { turn, text, final: false });
  return draftOnSnapshot(next, listening(turn));
};

const draw = async (state: DraftState, rows: { send?: { sendId: string } }[] = []) => {
  mounted = await mount(
    <>
      <LiveDraftBubbles drafts={state.drafts} rows={rows} />
      <RejectedChips drafts={state.drafts} ferretId="f-test" />
    </>,
  );
  const nodes = [...mounted.container.querySelectorAll('[data-live-draft]')] as HTMLElement[];
  return {
    count: nodes.length,
    text: nodes.map(node => node.textContent ?? ''),
    held: nodes.filter(node => node.hasAttribute('data-live-draft-held')).length,
    greyed: nodes.filter(node => node.hasAttribute('data-live-draft-not-sent')).length,
    nodes,
  };
};

describe('V3: held words are one "not sent yet" message that grows', () => {
  test('an unfinished sentence waiting for more is ONE bubble, marked not sent yet', async () => {
    const state = held(NO_DRAFTS, 3, 'Our budget for dinner is');
    expect(state.drafts).toHaveLength(1);
    const shown = await draw(state);
    expect(shown.count).toBe(1);
    expect(shown.held).toBe(1);
    expect(shown.text[0]).toContain('Our budget for dinner is');
    expect(shown.text[0]).toContain('Not sent yet');
  });

  test('more speech joins the same bubble: it grows, it never becomes a second one', async () => {
    let state = held(NO_DRAFTS, 3, 'Our budget for dinner is');
    state = draftOnSnapshot(state, hearing(4));
    expect(state.drafts).toHaveLength(1); // the next turn begins: still one bubble, with what was held in it
    expect(state.drafts[0]?.text).toBe('Our budget for dinner is');
    state = draftOnWords(state, { turn: 4, text: '', final: false });
    expect(state.drafts.map(draft => draft.text)).toEqual(['Our budget for dinner is']);
    state = draftOnWords(state, { turn: 4, text: 'thirty', final: false });
    expect(state.drafts.map(draft => draft.text)).toEqual(['Our budget for dinner is thirty']);
    state = draftOnWords(state, { turn: 4, text: 'thirty dollars', final: false });
    expect(state.drafts.map(draft => draft.text)).toEqual(['Our budget for dinner is thirty dollars']);
    expect((await draw(state)).count).toBe(1);
  });

  test('held again (the daemon sends the joined words): still one bubble, the words not doubled', async () => {
    let state = held(NO_DRAFTS, 3, 'Our budget for dinner is');
    state = held(state, 4, 'Our budget for dinner is thirty dollars and');
    expect(state.drafts.map(draft => draft.text)).toEqual(['Our budget for dinner is thirty dollars and']);
    state = held(state, 5, 'Our budget for dinner is thirty dollars and a tip');
    const shown = await draw(state);
    expect(shown.count).toBe(1);
    expect(shown.held).toBe(1);
    expect(shown.text[0]).toContain('Our budget for dinner is thirty dollars and a tip');
  });

  test('a turn held for the lock and then joined is one bubble too, and it becomes the sent message', async () => {
    let state = held(NO_DRAFTS, 2, 'okay so');
    state = draftOnSnapshot(state, hearing(3));
    state = draftOnWords(state, { turn: 3, text: 'we ship it today', final: true });
    expect(state.drafts).toHaveLength(1);
    expect(state.drafts[0]?.text).toBe('okay so we ship it today');
    // The joined words go: the turn that sent is the one message, under its send id.
    state = draftOnWords(state, { turn: 3, text: 'okay so we ship it today', final: true });
    state = draftOnSnapshot(state, listening(4, { last: { turn: 3, outcome: 'sent', sendId: 's:3' } }));
    expect(state.drafts).toHaveLength(1);
    expect(state.drafts[0]).toMatchObject({ turn: 3, sendId: 's:3', text: 'okay so we ship it today' });
    expect(state.drafts[0]?.held).toBeUndefined();
    // And once the chat has the row, the bubble is gone.
    expect((await draw(state, [{ send: { sendId: 's:3' } }])).count).toBe(0);
  });
});

describe('V3: held words that run out unsent are ONE greyed bubble', () => {
  test('another voice dropped before its final words arrive keeps the held lead separate', () => {
    let state = held(NO_DRAFTS, 3, 'okay so');
    state = draftOnSnapshot(state, hearing(4));
    state = draftOnSnapshot(state, listening(4, { last: { turn: 4, outcome: 'dropped', code: 'other_speaker' } }));
    state = draftOnWords(state, { turn: 4, text: 'buy now friend', final: true });
    expect(state.drafts).toEqual([
      { turn: 3, text: 'okay so', final: false, held: true },
      { turn: 4, text: 'buy now friend', final: true, notSent: 'other_speaker' },
    ]);
    expect(draftOnWords(state, { turn: 4, text: 'buy now friend', final: true })).toBe(state);
  });

  test('a noise turn restores the held words, which remain claimable when the hold expires', async () => {
    let state = held(NO_DRAFTS, 3, 'okay so');
    state = draftOnSnapshot(state, hearing(4));
    state = draftOnSnapshot(state, listening(4, { last: { turn: 4, outcome: 'dropped', code: 'no_words' } }));
    expect(state.drafts).toEqual([{ turn: 3, text: 'okay so', final: false, held: true }]);
    const waiting = await draw(state);
    expect(waiting.count).toBe(1);
    expect(waiting.held).toBe(1);
    expect(waiting.text[0]).toContain('okay so');
    expect(waiting.text[0]).toContain('Not sent yet');
    await mounted?.unmount();
    state = draftOnWords(state, { turn: 3, text: 'okay so', final: true });
    state = draftOnSnapshot(state, listening(4, { last: { turn: 3, outcome: 'dropped', code: 'speaker_unsure' } }));
    const expired = await draw(state);
    expect(expired.count).toBe(1);
    expect(expired.held).toBe(0);
    expect(expired.greyed).toBe(1);
    expect(expired.text[0]).toContain('okay so');
    expect(expired.text[0]).toContain('not sent, too short');
    expect(expired.nodes[0]?.querySelector('[data-live-draft-claim="3"]')?.textContent).toBe('That was me');
  });

  test('three short fragments held one after another, then nothing: one greyed bubble with its reason', async () => {
    let state = held(NO_DRAFTS, 2, 'okay');
    state = held(state, 3, 'okay so');
    state = held(state, 4, 'okay so then');
    state = draftOnWords(state, { turn: 4, text: 'okay so then', final: true });
    state = draftOnSnapshot(state, listening(5, { last: { turn: 4, outcome: 'dropped', code: 'speaker_unsure' } }));
    const shown = await draw(state);
    expect(shown.count).toBe(1);
    expect(shown.greyed).toBe(1);
    expect(shown.held).toBe(0);
    expect(shown.text[0]).toContain('okay so then');
    expect(shown.text[0]).toContain('not sent, too short');
  });

  test("another voice's turn while words are held is its own greyed bubble; the held words stay one 'not sent yet' bubble", async () => {
    let state = held(NO_DRAFTS, 2, 'okay so');
    state = draftOnSnapshot(state, hearing(3));
    state = draftOnWords(state, { turn: 3, text: 'buy now friend', final: false });
    state = draftOnWords(state, { turn: 3, text: 'buy now friend', final: true });
    state = draftOnSnapshot(state, listening(3, { last: { turn: 3, outcome: 'dropped', code: 'other_speaker' } }));
    const shown = await draw(state);
    expect(shown.count).toBe(2);
    expect(shown.held).toBe(1);
    expect(shown.greyed).toBe(1);
    const heldText = shown.nodes.find(node => node.hasAttribute('data-live-draft-held'))?.textContent ?? '';
    expect(heldText).toContain('okay so');
    expect(heldText).not.toContain('buy now');
    // Nothing followed in time: the held words are dropped (one more outcome, for their own turn), and still ONE bubble of theirs.
    state = draftOnWords(state, { turn: 2, text: 'okay so', final: true });
    state = draftOnSnapshot(state, listening(3, { last: { turn: 2, outcome: 'dropped', code: 'speaker_unsure' } }));
    await mounted?.unmount();
    const after = await draw(state);
    expect(after.count).toBe(2);
    expect(after.held).toBe(0);
    expect(after.greyed).toBe(2);
  });

  test('a long run of held fragments never stacks: one bubble at every step', () => {
    let state = NO_DRAFTS;
    let said = '';
    for (let turn = 0; turn < 8; turn += 1) {
      said = `${said} part${turn}`.trim();
      state = held(state, turn, said);
      expect(state.drafts).toHaveLength(1);
    }
  });
});

describe('round 2: the held words are tracked by state, never by comparing text, and only restored while the machine still holds them', () => {
  /** Another voice's turn 4 begins while turn 3's words are held and is dropped; its words open with the same words as the held ones. */
  const otherSounds = (state: DraftState, spoken: string, order: 'words-first' | 'drop-first'): DraftState => {
    let next = draftOnSnapshot(state, hearing(4));
    if (order === 'words-first') {
      next = draftOnWords(next, { turn: 4, text: spoken, final: false });
      next = draftOnWords(next, { turn: 4, text: spoken, final: true });
    }
    next = draftOnSnapshot(next, listening(4, { last: { turn: 4, outcome: 'dropped', code: 'other_speaker' } }));
    if (order === 'drop-first') next = draftOnWords(next, { turn: 4, text: spoken, final: true });
    return next;
  };

  test.each(['words-first', 'drop-first'] as const)(
    "another voice's dropped turn that opens with the held words (%s) leaves the held words as ONE bubble, and they grey and claim when the hold expires",
    async order => {
      let state = otherSounds(held(NO_DRAFTS, 3, 'okay so'), 'okay sorry to interrupt', order);
      expect(state.drafts).toEqual([
        { turn: 3, text: 'okay so', final: false, held: true },
        { turn: 4, text: 'okay sorry to interrupt', final: true, notSent: 'other_speaker' },
      ]);
      // The hold runs out: the earlier turn is dropped, unsent and claimable, and the other voice's words are still its own bubble.
      state = draftOnWords(state, { turn: 3, text: 'okay so', final: true });
      state = draftOnSnapshot(state, listening(4, { last: { turn: 3, outcome: 'dropped', code: 'speaker_unsure' } }));
      const shown = await draw(state);
      expect(shown.count).toBe(2);
      expect(shown.greyed).toBe(2);
      expect(shown.text[0]).toContain('okay so');
      expect(shown.nodes[0]?.querySelector('[data-live-draft-claim="3"]')?.textContent).toBe('That was me');
    },
  );

  test('a joined turn the machine itself drops when the hold runs out stays ONE greyed bubble (the joined words are not given back)', () => {
    let state = held(NO_DRAFTS, 2, 'okay so');
    state = held(state, 3, 'okay so then');
    state = draftOnWords(state, { turn: 3, text: 'okay so then', final: true });
    state = draftOnSnapshot(state, listening(4, { last: { turn: 3, outcome: 'dropped', code: 'speaker_unsure' } }));
    expect(state.drafts).toEqual([{ turn: 3, text: 'okay so then', final: true, notSent: 'speaker_unsure' }]);
  });

  test('final words for the joined turn arrive and the delivery is then cancelled (phone_silent): the daemon kept the whole transcript, so no live hold comes back', () => {
    let state = held(NO_DRAFTS, 3, 'okay so');
    state = draftOnSnapshot(state, hearing(4));
    state = draftOnWords(state, { turn: 4, text: 'okay so we ship it today', final: true });
    state = draftOnSnapshot(state, snap({ state: 'working', turn: 4 }));
    state = draftOnSnapshot(state, listening(4, { last: { turn: 4, outcome: 'cancelled', code: 'phone_silent' } }));
    expect(state.drafts).toEqual([]);
  });

  test('a turn that fails before its words are final still gives the held words back (the daemon still holds them)', () => {
    let state = held(NO_DRAFTS, 3, 'okay so');
    state = draftOnSnapshot(state, hearing(4));
    state = draftOnWords(state, { turn: 4, text: 'we ship', final: false });
    state = draftOnSnapshot(state, listening(4, { last: { turn: 4, outcome: 'failed', code: 'engine_behind' } }));
    expect(state.drafts).toEqual([{ turn: 3, text: 'okay so', final: false, held: true }]);
  });
});

describe('round 3: a lead the daemon already expired is never restored as a live hold', () => {
  test("the caller's Stop over the reply: the expired held words stay ONE greyed claimable bubble, not a phantom 'Not sent yet'", () => {
    let state = held(NO_DRAFTS, 3, 'okay so');
    state = draftOnSnapshot(state, hearing(4));
    state = draftOnWords(state, { turn: 4, text: 'Stop.', final: false });
    state = draftOnSnapshot(state, snap({ state: 'working', turn: 4 }));
    // The daemon expires the held words the moment the lock vouches for the stop, then settles the stop turn.
    state = draftOnSnapshot(
      state,
      snap({ state: 'working', turn: 4, last: { turn: 3, outcome: 'dropped', code: 'speaker_unsure' } }),
    );
    state = draftOnWords(state, { turn: 3, text: 'okay so', final: true });
    state = draftOnSnapshot(state, listening(4, { last: { turn: 4, outcome: 'dropped', code: 'stop_word' } }));
    expect(state.drafts).toEqual([{ turn: 3, text: 'okay so', final: true, notSent: 'speaker_unsure' }]);
  });

  test("another voice's turn in between raises `ended`, and a valid restore (the daemon still holds the lead) still happens", () => {
    let state = held(NO_DRAFTS, 3, 'okay so');
    state = draftOnSnapshot(state, hearing(4));
    state = draftOnSnapshot(state, listening(4, { last: { turn: 4, outcome: 'dropped', code: 'other_speaker' } }));
    state = draftOnSnapshot(state, hearing(5));
    state = draftOnWords(state, { turn: 5, text: 'we ship', final: false });
    state = draftOnSnapshot(state, listening(5, { last: { turn: 5, outcome: 'failed', code: 'engine_behind' } }));
    expect(state.drafts).toContainEqual({ turn: 3, text: 'okay so', final: false, held: true });
    expect(state.drafts.filter(draft => draft.held === true)).toHaveLength(1);
  });
});

describe('round 4: the held lead the daemon expires is greyed whatever else happened in between (a table, not a single order)', () => {
  const drop = (state: DraftState, turn: number, code: 'speaker_unsure' | 'other_speaker', over: number): DraftState =>
    draftOnSnapshot(state, snap({ state: 'working', turn: over, last: { turn, outcome: 'dropped', code } }));
  /** Another voice says `text` as `turn` while turn 2's words are held; the lock drops it and gives the held words back. */
  const otherVoice = (state: DraftState, turn: number, text: string): DraftState => {
    let next = draftOnSnapshot(state, hearing(turn));
    next = draftOnWords(next, { turn, text, final: false });
    return draftOnSnapshot(next, listening(turn, { last: { turn, outcome: 'dropped', code: 'speaker_unsure' } }));
  };
  const stopTurn = (state: DraftState, turn: number): DraftState => {
    let next = draftOnSnapshot(state, hearing(turn));
    next = draftOnWords(next, { turn, text: 'Stop.', final: false });
    return draftOnSnapshot(next, snap({ state: 'working', turn }));
  };
  const settleStop = (state: DraftState, turn: number): DraftState =>
    draftOnSnapshot(state, listening(turn, { last: { turn, outcome: 'dropped', code: 'stop_word' } }));
  const lead: LiveDraft = { turn: 2, text: 'okay so', final: true, notSent: 'speaker_unsure' };
  const other: LiveDraft = { turn: 3, text: 'buy now', final: false, notSent: 'speaker_unsure' };

  test("another voice between the held words and the caller's Stop: the expired words are ONE greyed bubble, never a phantom live hold", async () => {
    let state = otherVoice(held(NO_DRAFTS, 2, 'okay so'), 3, 'buy now');
    state = stopTurn(state, 4);
    state = drop(state, 2, 'speaker_unsure', 4);
    state = draftOnWords(state, { turn: 2, text: 'okay so', final: true });
    state = settleStop(state, 4);
    expect(state.drafts).toEqual([lead, other]);
    const shown = await draw(state);
    expect(shown.held).toBe(0);
    expect(shown.nodes[0]?.querySelector('[data-live-draft-claim="2"]')?.textContent).toBe('That was me');
  });

  test.each([
    [
      'the stop turn settles first, then the daemon expires the held words',
      (state: DraftState) => {
        let next = settleStop(stopTurn(state, 4), 4);
        next = drop(next, 2, 'speaker_unsure', 4);
        return draftOnWords(next, { turn: 2, text: 'okay so', final: true });
      },
      [lead, other],
    ],
    [
      'the expire frame comes before the stop turn begins',
      (state: DraftState) => {
        let next = drop(state, 2, 'speaker_unsure', 3);
        next = draftOnWords(next, { turn: 2, text: 'okay so', final: true });
        return settleStop(stopTurn(next, 4), 4);
      },
      [lead, other],
    ],
    [
      'the final words arrive before the expire frame is read',
      (state: DraftState) => {
        let next = stopTurn(state, 4);
        next = draftOnWords(next, { turn: 2, text: 'okay so', final: true });
        next = drop(next, 2, 'speaker_unsure', 4);
        return settleStop(next, 4);
      },
      [{ ...lead, final: false }, other],
    ],
    [
      'the stop turn already heard its own words and the held words expire under it',
      (state: DraftState) => {
        let next = stopTurn(state, 4);
        next = drop(next, 2, 'speaker_unsure', 4);
        next = draftOnWords(next, { turn: 4, text: 'Stop.', final: true });
        next = draftOnWords(next, { turn: 2, text: 'okay so', final: true });
        return settleStop(next, 4);
      },
      [lead, other],
    ],
  ])('%s', (_name, run, expected) => {
    const state = run(otherVoice(held(NO_DRAFTS, 2, 'okay so'), 3, 'buy now'));
    expect(state.drafts.map(({ turn, text, notSent, final }) => ({ turn, text, notSent, final }))).toEqual(
      expected.map(({ turn, text, notSent, final }) => ({ turn, text, notSent, final })),
    );
    expect(state.drafts.filter(draft => draft.held === true)).toEqual([]);
  });

  test('a turn that already has its own words keeps only those when the held words under it expire; they are never given back', () => {
    let state = otherVoice(held(NO_DRAFTS, 2, 'okay so'), 3, 'buy now');
    state = draftOnSnapshot(state, hearing(4));
    state = draftOnWords(state, { turn: 4, text: 'we ship', final: false });
    state = draftOnSnapshot(state, snap({ state: 'working', turn: 4 }));
    state = drop(state, 2, 'speaker_unsure', 4);
    expect(state.drafts.find(draft => draft.turn === 4)).toEqual({ turn: 4, text: 'we ship', final: false });
    // That turn then fails before it is final: nothing live comes back for words the daemon already dropped.
    state = draftOnSnapshot(state, listening(4, { last: { turn: 4, outcome: 'failed', code: 'engine_behind' } }));
    expect(state.drafts.filter(draft => draft.held === true)).toEqual([]);
    expect(state.drafts.find(draft => draft.turn === 2)).toMatchObject({ notSent: 'speaker_unsure' });
  });

  test('the expire frame for a lead no draft carries and that is already behind `ended` changes nothing', () => {
    let state = otherVoice(held(NO_DRAFTS, 2, 'okay so'), 3, 'buy now');
    state = draftOnSnapshot(state, listening(3, { last: { turn: 1, outcome: 'dropped', code: 'speaker_unsure' } }));
    expect(state.drafts).toHaveLength(2);
    expect(state.drafts.find(draft => draft.turn === 1)).toBeUndefined();
  });
});

describe('round 5: the not-sent drafts kept are the latest OUTCOMES, not the highest turn numbers', () => {
  const rejected = (state: DraftState, turn: number, text: string): DraftState => {
    let next = draftOnSnapshot(state, hearing(turn));
    next = draftOnWords(next, { turn, text, final: false });
    return draftOnSnapshot(next, listening(turn, { last: { turn, outcome: 'dropped', code: 'other_speaker' } }));
  };
  const expire = (state: DraftState, turn: number, over: number): DraftState =>
    draftOnSnapshot(
      state,
      snap({ state: 'working', turn: over, last: { turn, outcome: 'dropped', code: 'speaker_unsure' } }),
    );
  /** Turn 2's words are held; another voice is rejected twice (turns 3, 4); then the daemon expires the held words. */
  const expiredAfterTwoRejections = (): DraftState => {
    let state = rejected(rejected(held(NO_DRAFTS, 2, 'okay so'), 3, 'buy now'), 4, 'sale today');
    state = expire(state, 2, 4);
    return draftOnWords(state, { turn: 2, text: 'okay so', final: true });
  };

  test('held words, two rejected other-voice phrases, then the expiry: the greyed bubble still has "That was me"', async () => {
    const state = expiredAfterTwoRejections();
    expect(state.drafts.find(draft => draft.turn === 2)).toMatchObject({
      text: 'okay so',
      notSent: 'speaker_unsure',
    });
    expect(state.drafts.filter(draft => draft.notSent !== undefined)).toHaveLength(2);
    const shown = await draw(state);
    expect(
      shown.nodes.find(node => node.textContent?.includes('okay so'))?.querySelector('[data-live-draft-claim="2"]')
        ?.textContent,
    ).toBe('That was me');
  });

  test('the oldest outcome goes, whatever its turn number, and the screen order stays by turn', () => {
    const state = expiredAfterTwoRejections();
    expect(state.drafts.map(draft => draft.turn)).toEqual([2, 4]);
  });

  test('a fresh caller utterance after it stays clean: no lead, no greyed words, nothing held', () => {
    let state = draftOnSnapshot(expiredAfterTwoRejections(), hearing(5));
    state = draftOnWords(state, { turn: 5, text: 'we ship friday', final: false });
    const fresh = state.drafts.find(draft => draft.turn === 5);
    expect(fresh).toEqual({ turn: 5, text: 'we ship friday', final: false });
    expect(state.drafts.filter(draft => draft.held === true)).toEqual([]);
  });
});
