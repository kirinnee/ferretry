import { describe, expect, it } from 'bun:test';
import { yesNoOrder } from '@ferretry/core-asks/contract';
import type { AskRow } from '../../../contract/index.ts';
import { arrivals, deckOrder, keepOpen, openDeck } from '../../../app/features/deck/deck-order.ts';
import { intentOf, isTouch, lockOf, swipeThreshold } from '../../../app/features/deck/swipe-gesture.ts';
import {
  type DeckFacts,
  directionOfKey,
  resolveSwipe,
  snapshotOf,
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
  it('drops what was answered elsewhere, keeps what this device itself is answering, and offers what arrived after', () => {
    const deck = ['c', 'b', 'a'].map(ask);
    expect(keepOpen(deck, [{ id: ask('a') }, { id: ask('c') }]).map(String)).toEqual(['c', 'a']);
    // `b` was hidden by this device's own button: the card stays until the machine has the answer.
    expect(keepOpen(deck, [{ id: ask('a') }], new Set(['b'])).map(String)).toEqual(['b', 'a']);
    expect(
      arrivals([ask('a')], [r('a', 1, '2026-12-23T10:00:00Z'), r('z', 2, '2026-12-23T12:00:00Z')]).map(x =>
        String(x.id),
      ),
    ).toEqual(['z']);
  });
});

const answers = (...labels: string[]) =>
  labels.map((label, i) => ({ key: `k${i}`, label, needsText: false, guarded: true }));
const base: DeckFacts = {
  ask: { type: 'choice', state: 'open', raisedBy: 'agent' },
  fromFerret: true,
  notesReady: true,
  boxEmpty: true,
  answers: answers('Blue', 'Red'),
  ownedByPlugin: false,
  round: undefined,
  asking: false,
  version: '3:',
};
const kind = (change: Partial<DeckFacts>) => swipeKind({ ...base, ...change });
const openRound = { state: 'open', action: { type: 'choice' } };
const agenda = { type: 'agenda', state: 'open', raisedBy: 'agent' } as const;

describe('what may be swiped', () => {
  it('lets a ferret’s plain choice, yes/no and notice be swiped', () => {
    expect(kind({})).toBe('options');
    expect(kind({ ask: { type: 'yesno', state: 'open', raisedBy: 'agent' }, answers: answers('Yes', 'No') })).toBe(
      'yesno',
    );
    expect(kind({ ask: { type: 'notice', state: 'open', raisedBy: 'agent' }, answers: answers('Got it') })).toBe(
      'options',
    );
  });
  it('lets an open choice or got-it round with no request part be swiped', () => {
    expect(kind({ ask: agenda, round: openRound })).toBe('options');
    expect(kind({ ask: agenda, round: { ...openRound, action: { type: 'got-it' } }, answers: answers('Got it') })).toBe(
      'options',
    );
  });
  it('never swipes a permission, whoever raised it', () => {
    expect(
      kind({ ask: { type: 'permission', state: 'open', raisedBy: 'agent' }, answers: answers('Approve', 'Reject') }),
    ).toBe('none');
    expect(
      kind({ ask: { type: 'permission', state: 'open', raisedBy: 'daemon' }, answers: answers('Approve', 'Reject') }),
    ).toBe('none');
  });
  it('never swipes a secret, a form, a review, a task, or an answer that needs words', () => {
    for (const type of ['input', 'form', 'reply', 'review', 'task'] as const)
      expect(kind({ ask: { type, state: 'open', raisedBy: 'agent' } }), type).toBe('none');
    expect(kind({ answers: [{ key: 'reply', label: 'Send', needsText: true, guarded: true }] })).toBe('none');
    expect(kind({ ask: agenda, round: { ...openRound, action: { type: 'form' } } })).toBe('none');
    expect(kind({ ask: agenda, round: { ...openRound, action: { type: 'later' } } })).toBe('none');
  });
  it('never swipes more than three options, or an answer the machine could not refuse if the item changed', () => {
    expect(kind({ answers: answers('A', 'B', 'C') })).toBe('options');
    expect(kind({ answers: answers('A', 'B', 'C', 'D') })).toBe('none');
    expect(kind({ answers: [{ key: 'k0', label: 'A', needsText: false, guarded: false }] })).toBe('none');
  });
  it('never swipes a plugin’s own card, or a machine’s own ask', () => {
    expect(kind({ ownedByPlugin: true })).toBe('none');
    expect(kind({ fromFerret: false })).toBe('none');
    expect(kind({ ask: { type: 'choice', state: 'open', raisedBy: 'daemon' } })).toBe('none');
  });
  it('never swipes a round with ANY request part: a risky yes, a held configuration change, a sign-in', () => {
    expect(kind({ ask: agenda, round: { ...openRound, request: { match: { yes: 'yes' } } } })).toBe('none');
    // The real shape of a held change: a Request of kind `loosened-limit` with no match at all.
    expect(kind({ ask: agenda, round: { ...openRound, request: { kind: 'loosened-limit', yes: ['allow'] } } })).toBe(
      'none',
    );
    expect(kind({ ask: agenda, round: { ...openRound, request: {} } })).toBe('none');
  });
  it('never swipes a round that is not open', () => {
    expect(kind({ ask: agenda, round: { ...openRound, state: 'answered' } })).toBe('none');
    expect(kind({ ask: agenda, round: { ...openRound, answering: true } })).toBe('none');
  });
  it('waits for the whole ask, its notes and its round', () => {
    expect(kind({ ask: undefined })).toBe('none');
    expect(kind({ notesReady: false })).toBe('none');
    expect(kind({ ask: agenda, round: undefined })).toBe('none');
    expect(kind({ ask: { type: 'choice', state: 'answered', raisedBy: 'agent' } })).toBe('none');
  });
  it('treats a kind it does not know as not swipeable', () => {
    expect(kind({ ask: { type: 'something-new' as never, state: 'open', raisedBy: 'agent' } })).toBe('none');
  });
  it('is none with anything in the message box, and says why', () => {
    expect(kind({ boxEmpty: false })).toBe('none');
    expect(kind({ asking: true })).toBe('none');
    expect(swipeBlocked({ ...base, boxEmpty: false })).toBe('You have typed something: use the buttons or Send.');
    expect(swipeBlocked({ ...base, asking: true })).toBe('You have typed something: use the buttons or Send.');
    expect(swipeBlocked(base)).toBeUndefined();
  });
});

describe('which answer each direction gives', () => {
  const [a, b, c] = answers('Blue', 'Red', 'Green');
  it('follows the options list: ←, ↑, →; two are ← and →; one is ↑', () => {
    expect(swipeMap('options', [a, b, c] as never)).toEqual({ left: a, up: b, right: c });
    expect(swipeMap('options', [a, b] as never)).toEqual({ left: a, right: b });
    expect(swipeMap('options', [a] as never)).toEqual({ up: a });
  });
  it('puts No ← and Yes → whatever the listed order, by the rule every surface shares', () => {
    const [yes, no] = answers('Yes', 'No');
    expect(swipeMap('yesno', [yes, no] as never)).toEqual({ left: no, right: yes });
    expect(swipeMap('yesno', [no, yes] as never)).toEqual({ left: no, right: yes });
    expect(yesNoOrder([yes, no], x => x?.label ?? '')[0]).toBe(no);
  });
  it('gives nothing to a card that cannot be swiped', () => {
    expect(swipeMap('none', [a] as never)).toEqual({});
  });
  it('reads the arrow keys', () => {
    expect(['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'a'].map(key => directionOfKey(key))).toEqual([
      'left',
      'up',
      'right',
      'down',
      undefined,
    ]);
  });
});

describe('a swipe answers what the finger saw', () => {
  it('answers the choice that was shown when the finger locked', () => {
    const held = snapshotOf(base);
    expect(resolveSwipe('left', held, snapshotOf(base))).toEqual({ kind: 'answer', answer: base.answers[0] as never });
    expect(resolveSwipe('up', held, snapshotOf(base))).toEqual({ kind: 'none' });
  });
  it('answers nothing when the item was rewritten meanwhile: another version, or another choice behind the same key', () => {
    const held = snapshotOf(base);
    expect(resolveSwipe('left', held, snapshotOf({ ...base, version: '4:' })).kind).toBe('changed');
    expect(resolveSwipe('left', held, snapshotOf({ ...base, answers: answers('Green', 'Red') })).kind).toBe('changed');
    // A round: its etag is part of the version.
    expect(
      resolveSwipe('left', snapshotOf({ ...base, version: '1:abc' }), snapshotOf({ ...base, version: '1:def' })).kind,
    ).toBe('changed');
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
