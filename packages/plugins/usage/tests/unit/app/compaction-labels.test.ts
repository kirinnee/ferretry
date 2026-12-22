import { describe, expect, test } from 'bun:test';
import { LABEL_ROWS, placeCompactionLabels } from '../../../app/features/context/compaction-labels.ts';

describe('compaction labels on the growth chart', () => {
  test('lines far apart each keep the first row', () => {
    expect(placeCompactionLabels([40, 140, 240], 340).map(label => label.row)).toEqual([0, 0, 0]);
  });

  test('lines that would overlap drop to the next row, and a free row is reused', () => {
    const rows = placeCompactionLabels([40, 43, 46, 200, 203], 340).map(label => label.row);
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
    expect(edge).toEqual({ x: 330, row: 0, anchor: 'end', text: 'C1' });
    // 10px apart, so bare numbers: "1".."9" each clear the one before, but "10" is wider and "11" starts inside it.
    const wide = placeCompactionLabels(
      Array.from({ length: 11 }, (_, n) => 20 + n * 10),
      400,
    );
    expect(wide.slice(0, 10).every(label => label.row === 0)).toBe(true);
    expect(wide[10]?.row).toBe(1);
  });

  test('lines that leave no room for "C1" before the next line are named by their number alone, all of them', () => {
    // The phone's six compactions, 13px apart: "C1" is 16px wide and the next line is 13px away, so it would be struck through.
    const xs = [40, 53, 66, 79, 92, 105];
    const labels = placeCompactionLabels(xs, 340);
    expect(labels.map(label => label.text)).toEqual(['1', '2', '3', '4', '5', '6']);
    // Each number fits between its own line and the next one, on the first row, so no line runs through any of them.
    expect(labels.map(label => label.row)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  test('when every label has room it keeps the "C" and the number', () => {
    expect(placeCompactionLabels([40, 90, 140], 340).map(label => label.text)).toEqual(['C1', 'C2', 'C3']);
    expect(placeCompactionLabels([], 340)).toEqual([]);
  });
});
