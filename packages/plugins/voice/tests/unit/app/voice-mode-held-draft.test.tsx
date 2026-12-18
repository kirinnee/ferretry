import { afterEach, describe, expect, test } from 'bun:test';
import type { StreamSnapshot } from '../../../contract/index.ts';
import { LiveDraftBubbles } from '../../../app/components/live-draft.tsx';
import { type DraftState, draftOnSnapshot, draftOnWords, NO_DRAFTS } from '../../../app/lib/voice-mode/draft.ts';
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
  mounted = await mount(<LiveDraftBubbles drafts={state.drafts} ferretId="f-test" rows={rows} />);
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
    expect(expired.text[0]).toContain('Not sent — too short to tell');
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
    expect(shown.text[0]).toContain('Not sent — too short to tell');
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
