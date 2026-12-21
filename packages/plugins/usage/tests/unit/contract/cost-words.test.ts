/**
 * HOW A COST FIGURE IS WORDED, once for every reader (`fy usage spend`, `fy status`, the Info card). A figure that says $0 must
 * mean "nothing ran"; calls that ran but could not be priced are NOT zero, and a session not read yet is not a number at all.
 */
import { describe, expect, test } from 'bun:test';
import { costWords, figureKind, type LiveCost, nothingRead, sessionsMissing } from '../../../contract/index.ts';

const fig = (usdMicros: number, calls: number, unpricedCalls = 0) => ({ usdMicros, calls, unpricedCalls });
const usd = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`;
const covered = (patch: Partial<LiveCost['coverage']> = {}): LiveCost['coverage'] => ({
  sessions: 3,
  read: 3,
  pending: 0,
  unreadable: 0,
  omitted: 0,
  notAsked: 0,
  ...patch,
});

describe('what a figure is', () => {
  test('none when no call ran, unpriced when calls ran and none had a price, a floor when only some did', () => {
    expect(figureKind(fig(0, 0))).toBe('none');
    expect(figureKind(fig(0, 3, 3))).toBe('unpriced');
    expect(figureKind(fig(500, 3, 1))).toBe('floor');
    expect(figureKind(fig(500, 3))).toBe('priced');
  });

  test('a session not counted, not asked for or not read is missing from a total', () => {
    expect(sessionsMissing(covered({ pending: 1, unreadable: 1, notAsked: 2 }))).toBe(4);
    expect(nothingRead(covered({ read: 0, pending: 3 }))).toBe(true);
    expect(nothingRead(covered({ sessions: 0, read: 0 }))).toBe(false);
    expect(nothingRead(covered())).toBe(false);
  });
});

describe('the words of a figure', () => {
  test('mark an estimate with ~, an honest nothing as ~$0.00, and a floor with * and what part was priced', () => {
    expect(costWords(fig(1_230_000, 4), undefined, usd)).toBe('~$1.23');
    expect(costWords(fig(0, 0), undefined, usd)).toBe('~$0.00');
    expect(costWords(fig(1_230_000, 4, 1), undefined, usd)).toBe('~$1.23*');
    expect(costWords(fig(1_230_000, 4, 1), undefined, usd, true)).toBe('~$1.23* (3 of 4 calls priced)');
  });

  test('never print a price for calls that had none: unpriced, with how many', () => {
    expect(costWords(fig(0, 3, 3), undefined, usd)).toBe('unpriced (3)');
    expect(costWords(fig(0, 3, 3), undefined, usd, true)).toBe('no price for these 3 calls');
    expect(costWords(fig(0, 3, 3), covered({ pending: 1, read: 2 }), usd)).not.toContain('$');
  });

  test('say nothing could be stated when no session has been read yet, never $0', () => {
    expect(costWords(fig(0, 0), covered({ read: 0, pending: 3 }), usd)).toBe('not read yet');
    expect(costWords(fig(0, 0), covered({ read: 0, unreadable: 3 }), usd)).toBe('not readable');
  });

  test('mark a total as a floor while some session is missing from it, even when every call it holds was priced', () => {
    expect(costWords(fig(1_230_000, 4), covered({ pending: 1, read: 2 }), usd)).toBe('~$1.23*');
    expect(costWords(fig(1_230_000, 4), covered({ notAsked: 5 }), usd)).toBe('~$1.23*');
    expect(costWords(fig(0, 0), covered({ pending: 1, read: 2 }), usd)).toBe('~$0.00*');
  });
});
