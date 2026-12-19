import { describe, expect, test } from 'bun:test';
import { compareCells, renderChatCompare } from '../../realworld/bad-network/chat-tables.ts';
import type { Cell, ProfileResults } from '../../realworld/bad-network/results.ts';

const ms = (...values: number[]): Cell => ({ kind: 'ms', values, failures: [] });

describe('chat before/after tables', () => {
  test('a ratio under 0.9 is better, over 1.1 worse, between them the same', () => {
    expect(compareCells(ms(245), ms(25))).toEqual({ ratio: '0.10×', word: 'better' });
    expect(compareCells(ms(100), ms(150))).toEqual({ ratio: '1.50×', word: 'worse' });
    expect(compareCells(ms(100), ms(105))).toEqual({ ratio: '1.05×', word: 'same' });
  });

  test('a median of zero or a time before the signal was back has no ratio and no judgement', () => {
    expect(compareCells(ms(0), ms(0))).toEqual({ ratio: '-', word: 'same' });
    expect(compareCells(ms(769), ms(-29_728))).toEqual({ ratio: '-', word: '-' });
  });

  test('a text cell, or a run that failed everywhere, has nothing to compare', () => {
    const text: Cell = { kind: 'text', values: ['Sending'], failures: [] };
    expect(compareCells(text, text)).toEqual({ ratio: '-', word: '-' });
    const failed: Cell = { kind: 'ms', values: [], failures: ['no open'] };
    expect(compareCells(failed, ms(30))).toEqual({ ratio: '-', word: '-' });
  });

  test('every row has five cells and names both evidence files', () => {
    const before: Record<string, ProfileResults> = { clean: { sendShown: ms(245) } };
    const after: Record<string, ProfileResults> = { clean: { sendShown: ms(25), sendDelivered: ms(614) } };
    const table = renderChatCompare(before, { clean: 'b.json' }, after, { clean: 'a.json' });
    expect(table).toContain('BEFORE: b.json. AFTER: a.json.');
    expect(table).toContain('0.10× | better |');
    expect(table).toContain('not measured in BEFORE');
  });
});
