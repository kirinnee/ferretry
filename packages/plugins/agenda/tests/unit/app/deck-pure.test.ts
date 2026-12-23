import { describe, expect, it } from 'bun:test';
import type { AskRow } from '../../../contract/index.ts';
import { arrivals, deckOrder, keepOpen, openDeck } from '../../../app/features/deck/deck-order.ts';
import { intentOf, isTouch, lockOf, swipeThreshold } from '../../../app/features/deck/swipe-gesture.ts';
import {
  type DeckFacts,
  directionOfKey,
  swipeBlocked,
  swipeKind,
  swipeMap,
} from '../../../app/features/deck/swipe-rules.ts';

const ask = (id: string) => id as AskRow['id'];
const r = (id: string, urgency: number, at: string) => ({ id: ask(id), urgency: urgency as 0 | 1 | 2 | 3, at });

describe('the order of the deck', () => {
  it('puts the most urgent first, then the longest waiting, ties in list order', () => {
    const rows = [
      r('a', 1, '2026-12-23T10:00:00Z'),
      r('b', 3, '2026-12-23T11:00:00Z'),
      r('c', 3, '2026-12-23T09:00:00Z'),
      r('d', 1, '2026-12-23T10:00:00Z'),
    ];
    expect(deckOrder(rows).map(x => String(x.id))).toEqual(['c', 'b', 'a', 'd']);
    expect(openDeck(rows).map(String)).toEqual(['c', 'b', 'a', 'd']);
  });
  it('drops what was answered elsewhere and offers what arrived after', () => {
    expect(keepOpen(['c', 'b', 'a'].map(ask), [{ id: ask('a') }, { id: ask('c') }]).map(String)).toEqual(['c', 'a']);
    expect(
      arrivals([ask('a')], [r('a', 1, '2026-12-23T10:00:00Z'), r('z', 2, '2026-12-23T12:00:00Z')]).map(x =>
        String(x.id),
      ),
    ).toEqual(['z']);
  });
});

const answers = (...labels: string[]) => labels.map((label, i) => ({ key: `k${i}`, label, needsText: false }));
const base: DeckFacts = {
  ask: { type: 'choice', state: 'open' },
  notesReady: true,
  answers: answers('Blue', 'Red'),
  ownedByPlugin: false,
  round: undefined,
  asking: false,
};
const kind = (change: Partial<DeckFacts>) => swipeKind({ ...base, ...change });
const openRound = { state: 'open', action: { type: 'choice' } };

describe('what may be swiped', () => {
  it('lets a plain choice, yes/no, notice and task be swiped', () => {
    expect(kind({})).toBe('options');
    expect(kind({ ask: { type: 'yesno', state: 'open' }, answers: answers('Yes', 'No') })).toBe('yesno');
    expect(kind({ ask: { type: 'notice', state: 'open' }, answers: answers('Got it') })).toBe('options');
    expect(kind({ ask: { type: 'task', state: 'open' }, answers: answers('Done', 'Need more info') })).toBe('options');
  });
  it('lets an open agenda round be swiped', () => {
    expect(kind({ ask: { type: 'agenda', state: 'open' }, round: openRound })).toBe('options');
  });
  it('never swipes a permission, whoever raised it', () => {
    expect(kind({ ask: { type: 'permission', state: 'open' }, answers: answers('Approve', 'Reject') })).toBe('none');
  });
  it('never swipes a secret, a form or an answer that needs words', () => {
    expect(kind({ ask: { type: 'input', state: 'open' }, answers: [] })).toBe('none');
    expect(
      kind({ ask: { type: 'form', state: 'open' }, answers: [{ key: 'reply', label: 'Send', needsText: true }] }),
    ).toBe('none');
    expect(
      kind({
        ask: { type: 'review', state: 'open' },
        answers: [
          { key: 'g', label: 'Good', needsText: false },
          { key: 'n', label: 'Not good', needsText: true },
        ],
      }),
    ).toBe('none');
    expect(kind({ ask: { type: 'agenda', state: 'open' }, round: { ...openRound, action: { type: 'form' } } })).toBe(
      'none',
    );
  });
  it('never swipes more than three options', () => {
    expect(kind({ answers: answers('A', 'B', 'C') })).toBe('options');
    expect(kind({ answers: answers('A', 'B', 'C', 'D') })).toBe('none');
  });
  it('never swipes a plugin’s own card', () => {
    expect(kind({ ownedByPlugin: true })).toBe('none');
  });
  it('never swipes a risky yes, or a round that is not open', () => {
    const agenda = { type: 'agenda', state: 'open' } as const;
    expect(kind({ ask: agenda, round: { ...openRound, request: { match: { yes: 'yes' } } } })).toBe('none');
    expect(kind({ ask: agenda, round: { ...openRound, request: {} } })).toBe('options');
    expect(kind({ ask: agenda, round: { ...openRound, state: 'answered' } })).toBe('none');
    expect(kind({ ask: agenda, round: { ...openRound, answering: true } })).toBe('none');
  });
  it('waits for the whole ask, its notes and its round', () => {
    expect(kind({ ask: undefined })).toBe('none');
    expect(kind({ notesReady: false })).toBe('none');
    expect(kind({ ask: { type: 'agenda', state: 'open' }, round: undefined })).toBe('none');
    expect(kind({ ask: { type: 'choice', state: 'answered' } })).toBe('none');
  });
  it('treats a kind it does not know as not swipeable', () => {
    expect(kind({ ask: { type: 'something-new' as never, state: 'open' } })).toBe('none');
  });
  it('is none while a question waits in the box, and says why', () => {
    expect(kind({ asking: true })).toBe('none');
    expect(swipeBlocked({ ...base, asking: true })).toBe('Send or clear your question first');
    expect(swipeBlocked(base)).toBeUndefined();
  });
});

describe('which answer each direction gives', () => {
  const [a, b, c] = answers('Blue', 'Red', 'Green');
  it('follows the options list: ←, ↑, →; two are ← and →; one is ↑', () => {
    expect(swipeMap('options', [a, b, c].filter(Boolean) as never)).toEqual({ left: a, up: b, right: c });
    expect(swipeMap('options', [a, b] as never)).toEqual({ left: a, right: b });
    expect(swipeMap('options', [a] as never)).toEqual({ up: a });
  });
  it('puts No ← and Yes → whatever the listed order', () => {
    const [yes, no] = answers('Yes', 'No');
    expect(swipeMap('yesno', [yes, no] as never)).toEqual({ left: no, right: yes });
    expect(swipeMap('yesno', [no, yes] as never)).toEqual({ left: no, right: yes });
  });
  it('gives nothing to a card that cannot be swiped', () => {
    expect(swipeMap('none', [a] as never)).toEqual({});
  });
  it('reads the arrow keys', () => {
    expect([
      directionOfKey('ArrowLeft'),
      directionOfKey('ArrowUp'),
      directionOfKey('ArrowRight'),
      directionOfKey('ArrowDown'),
      directionOfKey('a'),
    ]).toEqual(['left', 'up', 'right', 'down', undefined]);
  });
});

describe('the finger', () => {
  it('swipes with touch only', () => {
    expect(isTouch({ pointerType: 'touch' })).toBe(true);
    expect(isTouch({ pointerType: 'mouse' })).toBe(false);
    expect(isTouch({ pointerType: 'pen' })).toBe(false);
  });
  it('locks sideways or vertical once', () => {
    expect(lockOf(3, 3)).toBeNull();
    expect(lockOf(30, 5)).toBe('sideways');
    expect(lockOf(2, 14)).toBeNull();
    expect(lockOf(2, 30)).toBe('vertical');
  });
  it('commits only past the threshold and only toward an answer the card gives', () => {
    const width = 390;
    const t = swipeThreshold(width);
    expect(t).toBeGreaterThanOrEqual(96);
    expect(t).toBeLessThanOrEqual(160);
    const gives = new Set(['left', 'down'] as const);
    expect(intentOf(-t, 0, width, gives)).toMatchObject({ direction: 'left', committed: true });
    expect(intentOf(-(t - 5), 0, width, gives).committed).toBe(false);
    expect(intentOf(t, 0, width, gives)).toMatchObject({ direction: 'right', committed: false });
    expect(intentOf(0, t, width, gives)).toMatchObject({ direction: 'down', committed: true });
  });
});
