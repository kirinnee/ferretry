import { afterEach, describe, expect, test } from 'bun:test';
import type { StreamSnapshot } from '../../../contract/index.ts';
import { RejectedChips } from '../../../app/features/speaker-lock/rejected-chips.tsx';
import { notSentLabel } from '../../../app/features/speaker-lock/speaker-view.ts';
import { draftOnSnapshot, draftOnWords, NO_DRAFTS } from '../../../app/lib/voice-mode/draft.ts';
import { outcomeSentence } from '../../../app/lib/voice-mode/outcome-sentence.ts';
import { type Mounted, mount } from '../../support/app/dom.ts';

/**
 * A turn far softer than the person's own (`too_quiet`, the machine's level gate): its words stay as a greyed chip with the reason and
 * "That was me", never as a message and with no sentence of its own. A code the page does not know changes nothing else.
 */
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const snap = (patch: Partial<StreamSnapshot>): StreamSnapshot => ({
  v: 2,
  state: 'listening',
  nonce: 'eeeeeeeeeeeeeeee',
  turn: 0,
  ...patch,
});

describe('the too-quiet chip', () => {
  test('a dropped turn with the code too_quiet stays as a greyed chip: "not sent, too quiet" and "That was me"', async () => {
    let state = draftOnSnapshot(NO_DRAFTS, snap({ state: 'hearing', turn: 3 }));
    state = draftOnWords(state, { turn: 3, text: 'please check the build', final: true });
    state = draftOnSnapshot(state, snap({ state: 'working', turn: 3 }));
    state = draftOnSnapshot(state, snap({ turn: 3, last: { turn: 3, outcome: 'dropped', code: 'too_quiet' } }));
    expect(state.drafts).toEqual([{ turn: 3, text: 'please check the build', final: true, notSent: 'too_quiet' }]);
    mounted = await mount(<RejectedChips drafts={state.drafts} ferretId="f-test" />);
    const chip = mounted.container.querySelector('.fy-voice-chip');
    expect(chip?.textContent).toContain('please check the build');
    expect(chip?.textContent).toContain('not sent, too quiet');
    expect(chip?.querySelector('[data-live-draft-claim="3"]')?.textContent).toBe('That was me');
    expect(notSentLabel('too_quiet')).toBe('not sent, too quiet');
  });

  test('it has no sentence of its own (the chip says it), and a code nobody knows is an ordinary no-words turn', () => {
    expect(outcomeSentence({ turn: 1, outcome: 'dropped', code: 'too_quiet' })).toBeNull();
    expect(outcomeSentence({ turn: 1, outcome: 'dropped', code: 'some_future_code' })).toBe('No words that time.');
    let state = draftOnSnapshot(NO_DRAFTS, snap({ state: 'hearing', turn: 1 }));
    state = draftOnWords(state, { turn: 1, text: 'hello there friend', final: true });
    state = draftOnSnapshot(state, snap({ turn: 1, last: { turn: 1, outcome: 'dropped', code: 'some_future_code' } }));
    expect(state.drafts).toEqual([]);
  });
});
