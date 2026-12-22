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
  readonly height?: number;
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

/** Keys that may differ between two rows of one width and scheme without meaning a different state: only a label. */
const LABEL_KEYS: readonly string[] = ['name'];

export interface CellsOptions {
  /** Row keys the sample may drop (a look, say): rows that differ ONLY in these may share a width and scheme. */
  readonly sample?: readonly string[];
}

/**
 * Two rows of one width and scheme that differ in something else (a state, a scene) would be silently collapsed into one by the
 * sample: so this throws, in sample AND full mode, so the first run fails and not only the nightly one.
 */
const refuseDroppedState = (all: readonly CellLike[], sample: readonly string[]): void => {
  const first = new Map<string, CellLike>();
  for (const row of all) {
    const key = `${String(cellWidth(row))}|${row.scheme ?? row.mode ?? ''}`;
    const other = first.get(key);
    if (other === undefined) {
      first.set(key, row);
      continue;
    }
    const a = other as Record<string, unknown>;
    const b = row as Record<string, unknown>;
    const differing = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
      name => !LABEL_KEYS.includes(name) && JSON.stringify(a[name]) !== JSON.stringify(b[name]),
    );
    const dropped = differing.filter(name => !sample.includes(name));
    if (dropped.length > 0)
      throw new Error(
        `cells(): two rows share width ${String(cellWidth(row))} and scheme ${row.scheme ?? row.mode ?? '?'} but differ in ${dropped.join(', ')}, and the sample would silently drop one: call cells() once per state, or name what may be dropped (cells(rows, { sample: ['${dropped[0]}'] }))`,
      );
  }
};

/**
 * The cells a visual test runs: the first phone-light and the first desktop-dark row (the nearest the list has when one is
 * missing), or every row under `FY_VISUAL_GRID=full`. Throws on an empty list, and on two rows of one width and scheme that
 * differ in anything but `name` and the keys `options.sample` names (see `refuseDroppedState`).
 */
export function cells<Row extends CellLike>(all: readonly Row[], options: CellsOptions = {}): readonly Row[] {
  if (all.length === 0)
    throw new Error('cells(): the matrix is empty, so no cell would run and the test would pass for nothing');
  refuseDroppedState(all, options.sample ?? []);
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
