/**
 * WHERE EVERY MARK AND LABEL OF A CHART GOES, PURE (topic pages, read 1 must-fix 1): the drawing is 340 units wide and scales to its box,
 * and the text is in the same units, so a label fits on every screen when it fits here. No label is given a room picked by hand: its room
 * is worked out from the text that has to go in it, and the plot gets what is left. The component only draws these numbers.
 *
 * `room(text)` is a generous width (capitals and wide digits included): a label is never wider than its room, and a test holds the room
 * inside the drawing for a long series name and a 6-digit value. A series name too long for its room is left out of the label (the
 * legend names the series).
 */

import type { ChartModel } from './topic-data-models.ts';

export const W = 340;
export const FONT = 12;
export const MAX_MARKS = 60;
/** The least height between two labels of a line's end: a line of text, with air. */
const LABEL_GAP = Math.ceil(FONT * 1.45);

export const room = (text: string): number => Math.ceil(text.length * FONT * 0.66);
const widest = (texts: readonly string[]): number => Math.max(0, ...texts.map(room));

/** Words wrapped to lines of at most `chars` characters (a word longer than a line is cut into pieces, never lost). */
export const wrapWords = (text: string, chars: number): readonly string[] => {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/u).filter(each => each !== '')) {
    let rest = word;
    while (rest.length > chars) {
      if (line !== '') {
        lines.push(line);
        line = '';
      }
      lines.push(rest.slice(0, chars));
      rest = rest.slice(chars);
    }
    if (line === '') line = rest;
    else if (line.length + 1 + rest.length <= chars) line = `${line} ${rest}`;
    else {
      lines.push(line);
      line = rest;
    }
  }
  if (line !== '') lines.push(line);
  return lines.length === 0 ? [''] : lines;
};

/**
 * What a mark says, in three steps of what may be left out when there is no room (the plot has a least width):
 *   0  the series name, the value and the unit     "Other 239000 ms"   (the name is left out of a mark whose text would not fit its limit)
 *   1  the value and the unit                       "239000 ms"
 *   2  the value alone                              "239000"          (the unit is then said ONCE above the chart)
 * A mark with no series name is NUMBERED ("2: 239000 ms") and the legend carries the same number, so no mark is told apart by colour alone.
 */
const LEAST_PLOT = 150;
const LEAST_BARS = 40;
interface Marks {
  readonly texts: readonly string[];
  readonly numbered: boolean;
  readonly unitAbove: boolean;
}
const marksFor = (
  names: readonly string[],
  values: readonly (string | undefined)[],
  unit: string,
  limit: number,
  level: 0 | 1 | 2,
  force = false,
): Marks => {
  const many = names.length > 1;
  const shown = names.map((_, index) => {
    const raw = values[index];
    return raw === undefined ? 'no value' : level === 2 || unit === '' ? raw : `${raw} ${unit}`;
  });
  const named = names.map((name, index) => `${name} ${shown[index] as string}`);
  // One series whose name does not fit numbers them ALL, so the legend's numbers and the marks always agree.
  const numbered = many && (force || level > 0 || named.some(text => room(text) > limit));
  const texts = names.map((_, index) => {
    const value = shown[index] as string;
    return !many ? value : numbered ? `${String(index + 1)}: ${value}` : `${names[index] as string} ${value}`;
  });
  return { texts, numbered, unitAbove: level === 2 && unit !== '' };
};

/** End labels pushed apart so no two print over each other: the same order, at least `gap` units between them, inside floor and ceiling. */
export const spreadLabels = (
  wanted: readonly number[],
  gap: number,
  floor: number,
  ceiling: number,
): readonly number[] => {
  const order = wanted.map((y, index) => ({ y, index })).sort((a, b) => a.y - b.y);
  const placed = order.map(each => each.y);
  for (let at = 0; at < placed.length; at += 1) {
    const before = placed[at - 1];
    placed[at] = Math.max(
      floor,
      before === undefined ? (placed[at] as number) : Math.max(placed[at] as number, before + gap),
    );
  }
  for (let at = placed.length - 1; at >= 0; at -= 1) {
    const after = placed[at + 1];
    placed[at] = Math.min(placed[at] as number, after === undefined ? ceiling : after - gap);
  }
  const result: number[] = [];
  order.forEach((each, at) => {
    result[each.index] = placed[at] as number;
  });
  return result;
};

// ─── a line ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface LineLayout {
  readonly height: number;
  /** Where the plot starts, and how wide it is (never less than {@link LEAST_PLOT} units). */
  readonly left: number;
  readonly plot: number;
  readonly yOf: (value: number) => number;
  readonly xOf: (at: number) => number;
  /** The axis numbers: their text, the x they END at (right-aligned) and their room. */
  readonly ticks: readonly {
    readonly text: string;
    readonly value: number;
    readonly y: number;
    readonly end: number;
    readonly room: number;
  }[];
  /** The label at the end of each series (absent for a series with no value): its text, where it STARTS, its baseline and its room. */
  readonly ends: readonly (
    | { readonly text: string; readonly x: number; readonly y: number; readonly room: number }
    | undefined
  )[];
  /** Marks carry a series number instead of its name (the legend says the same number). */
  readonly numbered: boolean;
  /** The unit is too long to stand beside every number: the chart says it once, above. */
  readonly unitAbove: boolean;
  /** False when even the shortest label leaves the plot less than its least width: a number would be cut, so the chart is not drawn. */
  readonly fits: boolean;
}

export const lineLayout = (model: ChartModel): LineLayout => {
  const H = 190;
  const TOP = 14;
  const BOTTOM = 30;
  const left = widest(model.ticks.map(tick => tick.text)) + 10;
  const lastOf = (series: (typeof model.series)[number]): { at: number; value: number } | undefined => {
    for (let at = series.points.length - 1; at >= 0; at -= 1) {
      const point = series.points[at];
      if (point !== undefined && point.value !== undefined) return { at: point.at, value: point.value };
    }
    return undefined;
  };
  const lasts = model.series.map(series => lastOf(series));
  const names = model.series.map(series => series.name);
  const values = lasts.map(end => (end === undefined ? undefined : String(end.value)));
  // The first step whose labels leave the plot its least width.
  const steps = ([0, 1, 2] as const).map(level => marksFor(names, values, model.unit, Math.floor(W * 0.38), level));
  const roomLeft = (each: Marks): number =>
    W - left - (widest(each.texts.filter((_, at) => lasts[at] !== undefined)) + 12);
  const found = steps.find(each => roomLeft(each) >= LEAST_PLOT);
  const marks = found ?? (steps.at(-1) as Marks);
  const texts = marks.texts.map((text, at) => (lasts[at] === undefined ? '' : text));
  const right = widest(texts) + 12;
  const plot = Math.max(LEAST_PLOT, W - left - right);
  const span = model.max - model.min || 1;
  const yOf = (value: number): number => TOP + (1 - (value - model.min) / span) * (H - TOP - BOTTOM);
  const xOf = (at: number): number => left + at * plot;
  const wanted = lasts.map(end => (end === undefined ? TOP : yOf(end.value) + FONT / 3));
  const ys = spreadLabels(wanted, LABEL_GAP, TOP, H - BOTTOM + FONT);
  return {
    height: H,
    left,
    plot,
    yOf,
    xOf,
    ticks: model.ticks.map(tick => ({
      text: tick.text,
      value: tick.value,
      y: yOf(tick.value) + 4,
      end: left - 6,
      room: room(tick.text),
    })),
    ends: lasts.map((end, index) =>
      end === undefined
        ? undefined
        : {
            text: texts[index] as string,
            x: xOf(end.at) + 8,
            y: ys[index] as number,
            room: room(texts[index] as string),
          },
    ),
    numbered: marks.numbered,
    unitAbove: marks.unitAbove,
    fits: found !== undefined,
  };
};

// ─── bars ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface BarsLayout {
  readonly height: number;
  readonly zero: number;
  readonly rows: readonly {
    readonly lines: readonly string[];
    readonly start: number;
    readonly barsFrom: number;
    /** One per series: its text, where the bar runs (x and width) and where the text starts and how much room it has. */
    readonly marks: readonly {
      readonly text: string;
      readonly bar: { readonly x: number; readonly width: number } | undefined;
      readonly textX: number;
      readonly room: number;
    }[];
  }[];
  /** Where a category name starts. */
  readonly pad: number;
  readonly barHeight: number;
  readonly step: number;
  readonly numbered: boolean;
  readonly unitAbove: boolean;
  /** False when even the shortest label leaves the bars less than their least length. */
  readonly fits: boolean;
}

export const barsLayout = (model: ChartModel): BarsLayout => {
  const first = model.series[0];
  const rows = (first?.points ?? []).slice(0, MAX_MARKS);
  const pad = 4;
  const limit = Math.floor(W * 0.55);
  const names = model.series.map(series => series.name);
  const textsOnce = (level: 0 | 1 | 2, force: boolean) =>
    rows.map((_, at) =>
      marksFor(
        names,
        model.series.map(series => {
          const value = series.points[at]?.value;
          return value === undefined ? undefined : String(value);
        }),
        model.unit,
        limit,
        level,
        force,
      ),
    );
  // One row that needs numbers numbers every row (the legend's numbers and the marks agree everywhere).
  const textsAt = (level: 0 | 1 | 2) => {
    const once = textsOnce(level, false);
    return once.some(row => row.numbered) ? textsOnce(level, true) : once;
  };
  // The first step whose labels leave the bars their least length.
  const levels = ([0, 1, 2] as const).map(level => textsAt(level));
  const roomAfter = (each: ReturnType<typeof textsAt>): number => W - pad - widest(each.flatMap(row => row.texts)) - 10;
  const fitting = levels.findIndex(each => roomAfter(each) >= LEAST_PLOT / 2);
  const chosen = levels[fitting === -1 ? 2 : fitting] as ReturnType<typeof textsAt>;
  const texts = chosen.map(row => row.texts);
  const valueRoom = widest(texts.flat());
  const barMax = Math.max(LEAST_BARS, W - pad - valueRoom - 10);
  const span = model.max - model.min || 1;
  const zero = pad + ((0 - model.min) / span) * barMax;
  const x = (value: number): number => pad + ((value - model.min) / span) * barMax;
  const BAR = 14;
  const GAP = 3;
  const chars = Math.max(10, Math.floor((W - 2 * pad) / (FONT * 0.66)));
  let top = 4;
  const laid = rows.map((row, at) => {
    const lines = wrapWords(row.label, chars);
    const start = top;
    const barsFrom = start + lines.length * (FONT + 3) + 3;
    top += lines.length * (FONT + 3) + 3 + model.series.length * (BAR + GAP) + 8;
    const marks = model.series.map((series, index) => {
      const value = series.points[at]?.value;
      const text = texts[at]?.[index] ?? '';
      if (value === undefined) return { text, bar: undefined, textX: zero + 4, room: room(text) };
      const end = x(value);
      return {
        text,
        bar: { x: Math.min(zero, end), width: Math.max(2, Math.abs(end - zero)) },
        textX: Math.max(end, zero) + 5,
        room: room(text),
      };
    });
    return { lines, start, barsFrom, marks };
  });
  const any = chosen[0];
  return {
    height: top + 2,
    zero,
    rows: laid,
    pad,
    barHeight: BAR,
    step: BAR + GAP,
    numbered: chosen.some(row => row.numbered),
    unitAbove: any?.unitAbove ?? false,
    fits: W - pad - valueRoom - 10 >= LEAST_BARS,
  };
};
