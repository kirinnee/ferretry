/** THE BEFORE/AFTER TABLES must keep every row at four cells: a `|` inside a measured value is escaped, never a new column. */
import { describe, expect, test } from 'bun:test';
import { renderComparison } from '../../realworld/bad-network/compare.ts';
import { cellCount, escapeCell, formatCell } from '../../realworld/bad-network/results.ts';

const TEXT_WITH_PIPE = 'screen said "Slow connection Change | Notifications are off"';

describe('table cells', () => {
  test('a pipe is escaped and a line break becomes a space', () => {
    expect(escapeCell('a | b\nc')).toBe('a \\| b c');
  });

  test('a row with an escaped pipe still has the cells it was given', () => {
    expect(cellCount(`| one | ${escapeCell('two | still two')} | three | four |`)).toBe(4);
    expect(cellCount('| one | two | three | four | five |')).toBe(5);
  });

  test('a measured value with a pipe renders as one AFTER cell, under four headers', () => {
    const after = {
      A: {
        answerBeforeUI: { kind: 'text' as const, values: [TEXT_WITH_PIPE], failures: [] },
      },
    };
    const table = renderComparison(after);
    const rows = table.split('\n').filter(line => line.startsWith('| 3c ') && line.includes('Slow connection'));
    expect(rows.length).toBe(1);
    expect(cellCount(rows[0] as string)).toBe(4);
    expect(rows[0]).toContain(escapeCell(formatCell(after.A.answerBeforeUI)));
  });

  test('every row names a concrete evidence file, never a glob', () => {
    const table = renderComparison({});
    expect(table).not.toContain('*');
    expect(table).toContain('before-results.json (first run, 90 s cold-open cap)');
  });
});
