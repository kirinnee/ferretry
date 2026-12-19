/**
 * Pure numbers for the voice rig: percentiles over runs, the cell a table prints, and the markdown table itself. No clock,
 * no disk. `bun run.ts --self-check` runs the checks at the bottom of `run.ts` against these.
 */

/** One measured cell: every run's value (or why it has none), so a failed run is shown and never silently dropped. */
export interface Cell {
  readonly unit: string;
  /** One entry per run: the number, or the reason there is none. */
  readonly runs: readonly (number | { readonly why: string })[];
}

export interface Summary {
  readonly n: number;
  readonly failed: number;
  readonly p50: number | undefined;
  readonly p95: number | undefined;
  readonly min: number | undefined;
  readonly max: number | undefined;
  readonly why: readonly string[];
}

/** The `p`-th percentile (0..1) by linear interpolation between closest ranks; `undefined` for no values. */
export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const at = Math.min(1, Math.max(0, p)) * (sorted.length - 1);
  const low = Math.floor(at);
  const high = Math.ceil(at);
  const lo = sorted[low] as number;
  const hi = sorted[high] as number;
  return lo + (hi - lo) * (at - low);
}

export function summarize(cell: Cell): Summary {
  const values = cell.runs.filter((run): run is number => typeof run === 'number');
  const why = cell.runs.flatMap(run => (typeof run === 'number' ? [] : [run.why]));
  return {
    n: cell.runs.length,
    failed: why.length,
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    min: values.length === 0 ? undefined : Math.min(...values),
    max: values.length === 0 ? undefined : Math.max(...values),
    why: [...new Set(why)],
  };
}

const fixed = (value: number | undefined, digits: number): string =>
  value === undefined ? '—' : value.toFixed(value >= 100 ? 0 : digits);

/** `p50 / p95 (n runs)` or the reasons when no run produced a number. */
export function describe(cell: Cell, digits = 0): string {
  const s = summarize(cell);
  if (s.p50 === undefined) return `none (${s.why.join('; ') || 'no runs'})`;
  const failed = s.failed === 0 ? '' : `, ${String(s.failed)} failed: ${s.why.join('; ')}`;
  return `${fixed(s.p50, digits)} / ${fixed(s.p95, digits)} ${cell.unit} (n=${String(s.n)}${failed})`;
}

/** A GitHub markdown table. */
export function table(head: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[]): string => `| ${cells.map(c => c.replaceAll('|', '\\|')).join(' | ')} |`;
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

/** Bytes per second over a window → MB per hour (decimal MB, as the plan states them). */
export const mbPerHour = (bytes: number, seconds: number): number => ((bytes / seconds) * 3600) / 1_000_000;
