/**
 * WHICH CELLS A VISUAL TEST RUNS. A visual matrix (width x scheme, sometimes x look) multiplies one assertion by every combination;
 * most of those add time, not evidence. `cells(all)` is the sample: ONE phone-light row and ONE desktop-dark row by default, every
 * row when `FY_VISUAL_GRID=full` (the nightly run). The sample changes how many cells run, never what a cell checks.
 *
 * List the riskiest look FIRST: the sample takes the first row that matches.
 *
 * A row carries at least a width (`width`, a `viewport` that is a number, a numeric string or `{ width }`, or `phone: true`) and a
 * scheme (`scheme` or `mode`, 'light' | 'dark'). When a list has no phone-light (or no desktop-dark) row it gets the nearest row it
 * has, so the sample is never empty. An empty input is a bug in the test and throws: an empty matrix would be a silent green.
 */

/** A row of a visual matrix: anything that says how wide it is and which scheme it draws. */
export interface CellLike {
  readonly width?: number;
  readonly viewport?: number | string | { readonly width: number };
  readonly phone?: boolean;
  readonly scheme?: string;
  readonly mode?: string;
}

/** The widest a phone is: the app's own phone breakpoint sits under it. */
const PHONE_MAX_WIDTH = 600;

export const cellWidth = (row: CellLike): number | undefined => {
  if (typeof row.width === 'number') return row.width;
  const viewport = row.viewport;
  if (typeof viewport === 'number') return viewport;
  if (typeof viewport === 'string') {
    const parsed = Number.parseInt(viewport, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return viewport?.width;
};

export const isPhoneCell = (row: CellLike): boolean => {
  if (row.phone !== undefined) return row.phone;
  const width = cellWidth(row);
  return width !== undefined && width <= PHONE_MAX_WIDTH;
};

const isDark = (row: CellLike): boolean => (row.scheme ?? row.mode) === 'dark';

/** True when the nightly run asked for every cell. */
export const fullGrid = (): boolean => process.env.FY_VISUAL_GRID === 'full';

/**
 * The cells a visual test runs: the first phone-light and the first desktop-dark row (the nearest the list has when one is
 * missing), or every row under `FY_VISUAL_GRID=full`. Throws on an empty list.
 */
export function cells<Row extends CellLike>(all: readonly Row[]): readonly Row[] {
  if (all.length === 0)
    throw new Error('cells(): the matrix is empty, so no cell would run and the test would pass for nothing');
  if (fullGrid()) return all;
  const phoneLight =
    all.find(row => isPhoneCell(row) && !isDark(row)) ??
    all.find(row => isPhoneCell(row)) ??
    all.find(row => !isDark(row));
  const desktopDark =
    all.find(row => !isPhoneCell(row) && isDark(row)) ??
    all.find(row => !isPhoneCell(row)) ??
    all.find(row => isDark(row));
  const picked = [phoneLight, desktopDark].filter((row): row is Row => row !== undefined);
  const sample = [...new Set(picked)];
  return sample.length > 0 ? sample : [all[0] as Row];
}
