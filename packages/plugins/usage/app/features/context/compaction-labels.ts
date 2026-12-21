/** One compaction's label on the chart: where it sits, on which row, and which way its text runs. */
export interface CompactionLabel {
  readonly x: number;
  /** The row from the top (0 is the first); `null` when every row it could take is taken: its line is drawn, its text is not. */
  readonly row: number | null;
  readonly anchor: 'start' | 'end';
}

/** What a label like "C12" takes, in pixels: ten-pixel text at six pixels a character, and a little air. */
const labelWidth = (number: number): number => 6 * (String(number).length + 1) + 4;
export const LABEL_ROWS = 3;

/**
 * Places the labels "C1".."Cn" of the compaction lines so none overlaps another. A label starts at its line; where a nearer
 * label is in the way it drops to the next row, and where all {@link LABEL_ROWS} rows are taken it is left out, which the
 * sentence under the chart still names. A label that would run off the right edge turns to run leftwards from its line.
 * Pure: `xs` are the lines' positions in order of time, `right` is the chart's inner right edge.
 */
export function placeCompactionLabels(xs: readonly number[], right: number): readonly CompactionLabel[] {
  const taken: number[] = Array.from({ length: LABEL_ROWS }, () => Number.NEGATIVE_INFINITY);
  return xs.map((x, index) => {
    const width = labelWidth(index + 1);
    const anchor: CompactionLabel['anchor'] = x + 3 + width > right ? 'end' : 'start';
    const from = anchor === 'start' ? x + 3 : x - 3 - width;
    const to = from + width;
    const row = taken.findIndex(edge => from >= edge);
    if (row < 0) return { x, row: null, anchor };
    taken[row] = to;
    return { x, row, anchor };
  });
}
