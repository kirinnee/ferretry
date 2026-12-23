/**
 * WHAT EACH VIEW DRAWS, PURE (topic pages, plan 2): the board's lanes, the timeline's bars, the chart's marks, worked out from a parsed
 * table and a view that was already proved against it. The components only draw what these return, so every number and every edge case
 * (an empty cell, a row without a date, a flat series) is a unit test and not a screenshot.
 */

import type { DataTable, ViewSpec } from './topic-data.ts';

type Of<K extends ViewSpec['as']> = Extract<ViewSpec, { as: K }>;

const numberAt = (table: DataTable, row: number, column: number): number | undefined => {
  const text = table.rows[row]?.[column] ?? '';
  if (text === '') return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
};

// ─── board ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const MAX_LANES = 12;
const NO_VALUE_LANE = 'No value';

interface BoardCard {
  readonly row: number;
  readonly title: string;
  readonly lines: readonly string[];
}
interface BoardLane {
  readonly name: string;
  readonly cards: readonly BoardCard[];
}
export type BoardModel =
  | { readonly ok: true; readonly lanes: readonly BoardLane[] }
  | { readonly ok: false; readonly sentence: string };

/** Lanes in the order their value first appears; an empty cell is the lane `No value`, last. More than {@link MAX_LANES} different values is no board. */
export const boardOf = (table: DataTable, view: Of<'board'>): BoardModel => {
  const lanes = new Map<string, BoardCard[]>();
  table.rows.forEach((row, index) => {
    const value = (row[view.by] as string) === '' ? NO_VALUE_LANE : (row[view.by] as string);
    const card: BoardCard = {
      row: index,
      title: row[view.label] as string,
      lines: view.columns
        .filter(at => at !== view.label && at !== view.by)
        .map(at => row[at] as string)
        .filter(cell => cell !== ''),
    };
    lanes.set(value, [...(lanes.get(value) ?? []), card]);
  });
  if (lanes.size > MAX_LANES)
    return {
      ok: false,
      sentence: `"${(table.columns[view.by] as { name: string }).name}" has ${String(lanes.size)} different values, too many for lanes (at most ${String(MAX_LANES)}). The table has every row.`,
    };
  const ordered = [...lanes.entries()].sort(([a], [b]) => Number(a === NO_VALUE_LANE) - Number(b === NO_VALUE_LANE));
  return { ok: true, lanes: ordered.map(([name, cards]) => ({ name, cards })) };
};

// ─── timeline ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const DAY = 86_400_000;
const dayOf = (text: string): number => Date.parse(`${text}T00:00:00Z`) / DAY;

interface TimelineBar {
  readonly row: number;
  readonly label: string;
  readonly from: string;
  readonly to: string;
  /** Fractions of the whole span, 0 to 1. A bar is never thinner than a point can be seen (the drawing sets its minimum). */
  readonly start: number;
  readonly width: number;
}
export interface TimelineModel {
  readonly bars: readonly TimelineBar[];
  /** Rows that have no start date (or an end before the start): left off the picture, said under it. */
  readonly left: number;
  readonly first: string;
  readonly last: string;
}

const dayText = (day: number): string => new Date(day * DAY).toISOString().slice(0, 10);

export const timelineOf = (table: DataTable, view: Of<'timeline'>): TimelineModel => {
  const kept: { row: number; label: string; from: number; to: number }[] = [];
  table.rows.forEach((cells, row) => {
    const from = cells[view.from] as string;
    const to = view.to === undefined ? '' : (cells[view.to] as string);
    if (from === '') return;
    const start = dayOf(from);
    const end = to === '' ? start : dayOf(to);
    if (end < start) return;
    kept.push({ row, label: cells[view.label] as string, from: start, to: end });
  });
  if (kept.length === 0) return { bars: [], left: table.rows.length, first: '', last: '' };
  const first = Math.min(...kept.map(bar => bar.from));
  const last = Math.max(...kept.map(bar => bar.to));
  const span = last - first || 1;
  return {
    bars: kept.map(bar => ({
      row: bar.row,
      label: bar.label,
      from: dayText(bar.from),
      to: dayText(bar.to),
      start: (bar.from - first) / span,
      width: (bar.to - bar.from) / span,
    })),
    left: table.rows.length - kept.length,
    first: dayText(first),
    last: dayText(last),
  };
};

// ─── chart ──────────────────────────────────────────────────────────────────────────────────────────────────────────

interface ChartPoint {
  readonly row: number;
  readonly label: string;
  /** The value, or undefined for an empty cell (a gap, never a zero). */
  readonly value: number | undefined;
}
interface ChartSeries {
  readonly name: string;
  readonly points: readonly ChartPoint[];
}
export interface ChartModel {
  readonly shape: 'bars' | 'line';
  readonly series: readonly ChartSeries[];
  /** The scale: 0 (or the lowest value when it is negative) to a round top. */
  readonly min: number;
  readonly max: number;
  readonly ticks: readonly number[];
  readonly unit: string;
}

/** A round top for the scale: 1, 2, 2.5, 5 or 10 times a power of ten, the first at or above `value`. */
export const niceTop = (value: number): number => {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find(each => each * power >= value) as number;
  return step * power;
};

export const chartOf = (table: DataTable, view: Of<'chart'>): ChartModel => {
  const labelKind = (table.columns[view.label] as { kind: string }).kind;
  const shape = labelKind === 'date' || labelKind === 'number' ? 'line' : 'bars';
  const order = table.rows.map((_, row) => row);
  // A line runs left to right in the order of its x, whatever order the rows were written in.
  if (shape === 'line') {
    const key = (row: number): number =>
      labelKind === 'date' ? dayOf(table.rows[row]?.[view.label] as string) : Number(table.rows[row]?.[view.label]);
    order.sort((a, b) => key(a) - key(b));
  }
  const series = view.series.map(column => ({
    name: (table.columns[column] as { name: string }).name,
    points: order.map(row => ({
      row,
      label: table.rows[row]?.[view.label] as string,
      value: numberAt(table, row, column),
    })),
  }));
  const values = series.flatMap(each => each.points.flatMap(point => (point.value === undefined ? [] : [point.value])));
  const min = Math.min(0, ...values);
  const top = niceTop(Math.max(0, ...values));
  const max = min < 0 ? Math.max(top, 0) : top;
  const ticks = [min, min + (max - min) / 2, max];
  return { shape, series, min, max, ticks, unit: view.unit };
};

/** A value with its unit, as every label of a chart says it: `9.4 ms`, `3`. */
export const withUnit = (value: number, unit: string): string =>
  unit === '' ? String(value) : `${String(value)} ${unit}`;
