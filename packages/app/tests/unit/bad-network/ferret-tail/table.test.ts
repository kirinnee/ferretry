/** THE FERRET-TAIL TABLE: every row, every profile, every cell is a number, a sentence or a reason, never blank. */
import { describe, expect, test } from 'bun:test';
import { emptyCell, type ProfileResults } from '../../../realworld/bad-network/results.ts';
import { ratioCell, rateCell, ROWS } from '../../../realworld/bad-network/ferret-tail/rows.ts';
import { renderReport } from '../../../realworld/bad-network/ferret-tail/table.ts';

const measured = (kind: 'ms' | 'bytes' | 'count' | 'text', values: (number | string)[], failures: string[] = []) => ({
  ...emptyCell(kind),
  values,
  failures,
});

describe('the rows', () => {
  test('every row reads a cell from an EMPTY profile without throwing, and says something', () => {
    for (const row of ROWS) expect(row.read({}).length).toBeGreaterThan(0);
  });
});

describe('ratioCell and rateCell', () => {
  test('a ratio needs both numbers and says why it cannot be made', () => {
    expect(ratioCell(undefined, undefined, 'x')).toBe('failed (no run produced both numbers)');
    expect(ratioCell(measured('bytes', [], ['link cut']), measured('bytes', [5]), 'x')).toBe('failed (link cut)');
    expect(ratioCell(measured('bytes', [10]), measured('bytes', [0]), 'x')).toBe('10.0× x (median of 1 runs)');
  });

  test('a rate is shown to one decimal, or the reason', () => {
    expect(rateCell(measured('count', [0.04]))).toBe('0.0 ms/s median / 0.0 ms/s worst (1 runs)');
    expect(rateCell(undefined)).toBe('failed (no run)');
  });
});

describe('renderReport', () => {
  test('escapes a pipe inside a cell so a row never grows a column', () => {
    // Arrange
    const profile: ProfileResults = { sendShown: measured('ms', [], ['a | b']) };
    // Act
    const page = renderReport({ baseSha: 's', runs: 1, when: 'now', profiles: { clean: profile }, fakes: {} });
    // Assert
    expect(page).toContain('failed (a \\| b)');
  });
});
