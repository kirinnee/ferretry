import { describe, expect, test } from 'bun:test';
import { LABEL_ROWS, placeCompactionLabels } from '../../../app/features/context/compaction-labels.ts';

describe('compaction labels on the growth chart', () => {
  test('lines far apart each keep the first row', () => {
    expect(placeCompactionLabels([40, 140, 240], 340).map(label => label.row)).toEqual([0, 0, 0]);
  });

  test('lines that would overlap drop to the next row, and a free row is reused', () => {
    const rows = placeCompactionLabels([40, 46, 52, 200, 206], 340).map(label => label.row);
    expect(rows).toEqual([0, 1, 2, 0, 1]);
  });

  test('when every row is taken the label is left out and its line stays', () => {
    const labels = placeCompactionLabels([40, 41, 42, 43, 44, 300], 340);
    expect(labels.map(label => label.row)).toEqual([0, 1, 2, null, null, 0]);
    expect(labels).toHaveLength(6);
    expect(LABEL_ROWS).toBe(3);
  });

  test('a label near the right edge runs leftwards, and a two-digit number is wider', () => {
    const [edge] = placeCompactionLabels([330], 340);
    expect(edge).toEqual({ x: 330, row: 0, anchor: 'end' });
    // 20px apart: "C1".."C10" each clear the one before, but "C10" is wider and "C11" starts inside it.
    const wide = placeCompactionLabels(
      Array.from({ length: 11 }, (_, n) => 20 + n * 20),
      400,
    );
    expect(wide.slice(0, 10).every(label => label.row === 0)).toBe(true);
    expect(wide[10]?.row).toBe(1);
  });
});
