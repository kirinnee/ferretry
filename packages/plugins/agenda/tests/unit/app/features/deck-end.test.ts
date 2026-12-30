/** WHAT THE END OF THE DECK COUNTS and the words it says (app/features/deck/deck-end.ts). Pure rows; the screen is `deck-end-view.test.tsx`. */

import { describe, expect, it } from 'bun:test';
import {
  comeBackLine,
  elsewhereLine,
  elsewhereOf,
  emptyLine,
  endCounts,
  type Elsewhere,
  mayBeMore,
  newLine,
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
    putOff: none,
    back: none,
    ...over,
  });

describe('what the end of the deck counts', () => {
  it('counts the skipped ones that are still open, in the order they were shown, and drops one that left', () => {
    const got = counts({ skipped: ids('A3', 'A1', 'A2'), rows: [row(1), row(3)] });
    expect(got.skipped.map(String)).toEqual(['A1', 'A3']);
    expect(got.empty).toBe(false);
  });

  it('is empty only when nothing is skipped, new or typed: every one of the three keeps it from being empty', () => {
    expect(counts().empty).toBe(true);
    expect(counts({ skipped: ids('A2') }).empty).toBe(false);
    expect(counts({ rows: [row(1), row(4)] }).empty).toBe(false);
    expect(counts({ rows: [row(1), row(4, { type: 'input' })] }).empty).toBe(false);
  });

  it('counts an item that came in after the deck opened as new, a typed value as typed, never in the deck', () => {
    const got = counts({ rows: [row(1), row(4), row(5, { type: 'input' })] });
    expect(got.fresh.map(each => String(each.id))).toEqual(['A4']);
    expect(got.typed).toBe(1);
  });

  it('counts an item that was handled here, left the list and stands in it again as new; one only on its way out is not', () => {
    expect(counts({ back: ids('A2') }).fresh.map(each => String(each.id))).toEqual(['A2']);
    expect(counts({ back: ids('A2') }).empty).toBe(false);
    expect(counts().fresh).toEqual([]);
  });

  it('does not count a put-off item as open: the line only says how many come back', () => {
    const got = counts({ putOff: ids('A1', 'A2'), rows: [] });
    expect(got.putOff).toBe(2);
    expect(got.empty).toBe(true);
  });

  it('says it in plain words, one and many', () => {
    expect(skippedQuestion(1)).toBe('You skipped 1. Look at it again?');
    expect(skippedQuestion(3)).toBe('You skipped 3. Look at them again?');
    expect(emptyLine('Inbox')).toBe('Your inbox is empty.');
    expect(newLine(1)).toBe('1 new item came in while you sorted.');
    expect(newLine(2)).toBe('2 new items came in while you sorted.');
    expect(typedLine(1)).toBe('1 item wants a typed value. It is in the list.');
    expect(typedLine(2)).toBe('2 items want a typed value. They are in the list.');
    expect(comeBackLine(1)).toBe('1 comes back later.');
    expect(comeBackLine(4)).toBe('4 come back later.');
  });
});

describe('what is open outside the deck', () => {
  const none: Elsewhere = { requests: 0, updates: 0, needs: 0, cut: false };
  const request = (n: number, over: Partial<AskRow> = {}) => row(n, { type: 'input', request: 'own', ...over });

  it('is never empty while a Request, a row of the other filter or a cut read waits', () => {
    expect(counts({ rows: [], skipped: ids() }).empty).toBe(true);
    for (const elsewhere of [
      { ...none, requests: 1 },
      { ...none, updates: 2 },
      { ...none, needs: 1 },
      { ...none, cut: true },
    ])
      expect(counts({ rows: [], elsewhere }).empty, JSON.stringify(elsewhere)).toBe(false);
    expect(counts({ rows: [], elsewhere: none }).empty).toBe(true);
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
