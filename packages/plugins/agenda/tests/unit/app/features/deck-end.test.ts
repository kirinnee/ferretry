/** WHAT THE END OF THE DECK COUNTS and the words it says (app/features/deck/deck-end.ts). Pure rows; the screen is `deck-end-view.test.tsx`. */

import { describe, expect, it } from 'bun:test';
import {
  elsewhereLine,
  elsewhereOf,
  emptyLine,
  endCounts,
  type Elsewhere,
  ferretEnd,
  mayBeMore,
  newLine,
  putOffLine,
  putOffOf,
  showPutOff,
  skippedQuestion,
  typedLine,
} from '../../../../app/features/deck/deck-end.ts';
import type { AskRow } from '../../../../contract/index.ts';
import { row } from '../../../support/app/ask-world.ts';

const id = (text: string) => text as AskRow['id'];
const ids = (...texts: string[]) => new Set(texts.map(id));
const none = ids();
const counts = (over: Partial<Parameters<typeof endCounts>[0]> = {}) =>
  endCounts({
    opened: [id('A1'), id('A2'), id('A3')],
    order: [id('A1'), id('A2'), id('A3')],
    rows: [row(1), row(2), row(3)],
    skipped: none,
    putOff: new Map(),
    back: none,
    ...over,
  });

describe('what the end of the deck counts', () => {
  it('counts the skipped ones that are still open, in the order they were shown, and drops one that left', () => {
    const got = counts({ skipped: ids('A3', 'A1', 'A2'), rows: [row(1), row(3)] });
    expect(got.skipped.map(String)).toEqual(['A1', 'A3']);
    expect(got.allDone).toBe(false);
  });

  it('is all done only when nothing is skipped, new or typed: every one of the three keeps it from being empty', () => {
    expect(counts().allDone).toBe(true);
    expect(counts({ skipped: ids('A2') }).allDone).toBe(false);
    expect(counts({ rows: [row(1), row(4)] }).allDone).toBe(false);
    expect(counts({ rows: [row(1), row(4, { type: 'input' })] }).allDone).toBe(false);
  });

  it('counts an item that came in after the deck opened as new, a typed value as typed, never in the deck', () => {
    const got = counts({ rows: [row(1), row(4), row(5, { type: 'input' })] });
    expect(got.fresh.map(each => String(each.id))).toEqual(['A4']);
    expect(got.typed).toBe(1);
  });

  it('counts an item that was handled here, left the list and stands in it again as new; one only on its way out is not', () => {
    expect(counts({ back: ids('A2') }).fresh.map(each => String(each.id))).toEqual(['A2']);
    expect(counts({ back: ids('A2') }).allDone).toBe(false);
    expect(counts().fresh).toEqual([]);
  });

  it('counts everything that is put off, not only what this pass put off, each once, and what came back not at all', () => {
    const got = counts({
      putOff: new Map([
        ['A1', new Date('2026-12-30T20:00:00Z')],
        ['A2', new Date('2026-12-30T19:00:00Z')],
        ['A3', new Date('2026-12-30T17:00:00Z')],
      ]),
      later: [
        row(1, { waiting: 'snoozed', snoozedUntil: '2026-12-30T18:00:00.000Z' }),
        row(8, { waiting: 'snoozed', snoozedUntil: '2026-12-31T18:00:00.000Z' }),
      ],
      back: ids('A3'),
      rows: [],
    });
    // A1 was put off anew a moment ago: its new time counts, not the one the list still says.
    expect(got.putOff).toEqual({ count: 3, next: new Date('2026-12-30T19:00:00Z') });
    expect(got.allDone).toBe(true);
  });

  it('says how many are put off and when the first comes back, and no time that is not known or has gone by', () => {
    const now = new Date(2026, 11, 30, 9, 0);
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0);
    expect(putOffLine({ count: 1, next: at(30, 16) }, now)).toBe('1 is put off. It comes back at 4:00 PM today.');
    expect(putOffLine({ count: 3, next: at(31, 9) }, now)).toBe(
      '3 are put off. The next comes back at 9:00 AM tomorrow.',
    );
    expect(putOffLine({ count: 2, next: undefined }, now)).toBe('2 are put off.');
    expect(putOffLine({ count: 2, next: at(30, 8) }, now)).toBe('2 are put off.');
    expect(putOffOf([row(1, { waiting: 'snoozed' })])).toEqual({ count: 1, next: undefined });
    expect(putOffOf([])).toEqual({ count: 0, next: undefined });
    expect([showPutOff(1), showPutOff(2)]).toEqual(['Show it', 'Show them']);
  });

  it('says it in plain words, one and many', () => {
    expect(skippedQuestion(1)).toBe('You skipped 1. Look at it again?');
    expect(skippedQuestion(3)).toBe('You skipped 3. Look at them again?');
    expect(emptyLine('Inbox')).toBe('Your inbox is empty.');
    expect(newLine(1)).toBe('1 new item came in while you sorted.');
    expect(newLine(2)).toBe('2 new items came in while you sorted.');
    expect(typedLine(1)).toBe('1 item wants a typed value. It is in the list.');
    expect(typedLine(2)).toBe('2 items want a typed value. They are in the list.');
  });
});

describe('what is open outside the deck', () => {
  const none: Elsewhere = { requests: 0, updates: 0, needs: 0, cut: false };
  const request = (n: number, over: Partial<AskRow> = {}) => row(n, { type: 'input', request: 'own', ...over });

  it('is never empty while a Request, a row of the other filter or a cut read waits', () => {
    expect(counts({ rows: [], skipped: ids() }).allDone).toBe(true);
    for (const elsewhere of [
      { ...none, requests: 1 },
      { ...none, updates: 2 },
      { ...none, needs: 1 },
      { ...none, cut: true },
      { ...none, moves: 1 },
    ])
      expect(counts({ rows: [], elsewhere }).allDone, JSON.stringify(elsewhere)).toBe(false);
    expect(counts({ rows: [], elsewhere: none }).allDone).toBe(true);
  });

  it('counts the updates under the questions and the questions under the updates, and the open Requests', () => {
    const rows = [row(1), row(2, { type: 'notice', urgency: 0 }), row(3, { type: 'notice', urgency: 0 })];
    expect(elsewhereOf(rows, [request(9)], 'needs', false)).toEqual({ requests: 1, updates: 2, needs: 0, cut: false });
    expect(elsewhereOf(rows, [], 'updates', true)).toEqual({ requests: 0, updates: 0, needs: 1, cut: true });
  });

  it('does not count a row that is put off: it comes back, and the end says so on its own line', () => {
    const rows = [row(1, { type: 'notice', urgency: 0, waiting: 'snoozed', snoozedUntil: '2026-12-20T10:00:00.000Z' })];
    expect(elsewhereOf(rows, [], 'needs', false)).toEqual({ requests: 0, updates: 0, needs: 0, cut: false });
  });

  it('says what is open in plain words, and that a cut read may hide more', () => {
    expect(elsewhereLine(none)).toBeNull();
    expect(elsewhereLine({ ...none, requests: 2, updates: 3 })).toBe('Still open: 2 requests and 3 updates.');
    expect(elsewhereLine({ ...none, requests: 1 })).toBe('Still open: 1 request.');
    expect(elsewhereLine({ ...none, needs: 1 })).toBe('Still open: 1 item that needs you.');
    expect(elsewhereLine({ ...none, needs: 2 })).toBe('Still open: 2 items that need you.');
    expect(elsewhereLine({ ...none, cut: true })).toBe('There may be more in the list.');
    expect(elsewhereLine({ ...none, updates: 1, cut: true })).toBe(
      'Still open: 1 update. There may be more in the list.',
    );
    expect(elsewhereLine({ ...none, moves: 1 })).toBe('1 move is still being made.');
    expect(elsewhereLine({ ...none, moves: 1, unsent: true })).toBe('1 move is not sent yet.');
    expect(elsewhereLine({ ...none, needs: 1, moves: 2 })).toBe(
      'Still open: 1 item that needs you. 2 moves are still being made.',
    );
  });
});

describe('the end of one ferret’s items', () => {
  const end = (over: Partial<Parameters<typeof ferretEnd>[0]> = {}) =>
    ferretEnd({
      name: 'Nova',
      needs: [],
      skipped: ids(),
      requests: 0,
      unknown: false,
      putOff: { count: 0, next: undefined },
      ...over,
    });
  const putOff = { count: 2, next: undefined };

  it('is about this ferret: nothing more, with what is put off beside it', () => {
    expect(end()).toEqual({ kind: 'nothing', title: 'Nothing more from Nova.', putOff: undefined });
    expect(end({ putOff })).toEqual({ kind: 'later', title: 'Nothing more from Nova.', putOff });
  });

  it('asks first about the skipped ones that are still open', () => {
    expect(end({ needs: [row(1), row(2)], skipped: ids('A1', 'A2', 'A3'), putOff })).toEqual({
      kind: 'skipped',
      title: 'You skipped 2. Look at them again?',
      putOff: undefined,
    });
  });

  it('is no end while one waits, a Request too, and while that is not known', () => {
    expect(end({ needs: [row(1), row(2)], skipped: ids('A1') })).toBeUndefined();
    expect(end({ requests: 1 })).toBeUndefined();
    expect(end({ unknown: true })).toBeUndefined();
  });
});

describe('whether a read may be missing something', () => {
  const whole = { next: null, held: false, failed: false, complete: true } as const;
  it('is false only when both lists were read to their end by this device', () => {
    expect(mayBeMore(whole, whole)).toBe(false);
  });
  it('is true for more pages, a failed read, a held copy, and a read that has not ended — in either list', () => {
    for (const bad of [
      { ...whole, next: 'c1', complete: false },
      { ...whole, failed: true },
      { ...whole, held: true },
      { ...whole, next: undefined, complete: false },
    ]) {
      expect(mayBeMore(bad, whole), JSON.stringify(bad)).toBe(true);
      expect(mayBeMore(whole, bad), JSON.stringify(bad)).toBe(true);
    }
  });
});
