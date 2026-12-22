/** One compaction's label on the chart: where it sits, on which row, and which way its text runs. */
export interface CompactionLabel {
  readonly x: number;
  /** The row from the top (0 is the first); `null` when every row it could take is taken: its line is drawn, its text is not. */
  readonly row: number | null;
  readonly anchor: 'start' | 'end';
  /** `C3`, or just `3` when the lines are too close for the longer one (the sentence under the chart says what a number is). */
  readonly text: string;
}

/** What a label takes, in pixels: ten-pixel text at six pixels a character, and a little air. */
const labelWidth = (number: number, prefix: boolean): number => 6 * (String(number).length + (prefix ? 1 : 0)) + 4;
/** Where a label starts, from its line. */
const GAP = 3;
export const LABEL_ROWS = 3;

/**
 * Places the labels "C1".."Cn" of the compaction lines so none overlaps another. A label starts at its line; where a nearer
 * label is in the way it drops to the next row, and where all {@link LABEL_ROWS} rows are taken it is left out, which the
 * sentence under the chart still names. A label that would run off the right edge turns to run leftwards from its line.
 * When the full label "C1" would run into the NEXT line (they are closer than the label is wide), every label is the bare number
 * instead, so the lines do not strike through the text. Pure: `xs` are the lines' positions in order of time, `right` is the chart's inner right edge.
 */
export function placeCompactionLabels(xs: readonly number[], right: number): readonly CompactionLabel[] {
  const taken: number[] = Array.from({ length: LABEL_ROWS }, () => Number.NEGATIVE_INFINITY);
  const prefix = xs.every((x, index) => {
    const next = xs[index + 1];
    return next === undefined || x + GAP + labelWidth(index + 1, true) <= next;
  });
  return xs.map((x, index) => {
    const width = labelWidth(index + 1, prefix);
    const text = `${prefix ? 'C' : ''}${String(index + 1)}`;
    const anchor: CompactionLabel['anchor'] = x + GAP + width > right ? 'end' : 'start';
    const from = anchor === 'start' ? x + GAP : x - GAP - width;
    const to = from + width;
    const row = taken.findIndex(edge => from >= edge);
    if (row < 0) return { x, row: null, anchor, text };
    taken[row] = to;
    return { x, row, anchor, text };
  });
}
