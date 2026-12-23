/**
 * THE MATHS OF THE TIMELINE CHART: the window, the zoom, the pinch, the rows bars stack into, the strip over the whole
 * length and the words a screen reader hears. Pure and total: nothing here touches the document, so every rule is a
 * table of numbers in a test.
 *
 * Positions are plain numbers on one axis (`0` to `length`). The chart does not know they are milliseconds or cents; the
 * caller's formatters say so.
 */

/** The part of the axis on screen. */
export interface TimelineWindow {
  readonly from: number;
  readonly to: number;
}

/** One bar. The chart reads these fields and nothing else about it. */
export interface TimelineBar {
  readonly key: string;
  readonly from: number;
  readonly to: number;
  /** The words of the bar when it is wide enough to carry them. */
  readonly label: string;
  /** The words when only a few letters fit; `label` is cut with an ellipsis when this is absent. */
  readonly short?: string;
  /** A name is shown whole or not at all (never cut with "…"): what does not fit is left out. */
  readonly whole?: boolean;
  /** A CSS colour, from the theme's tokens. */
  readonly tone: string;
  /** Drawn with stripes: the bar stands for waiting, not working. */
  readonly striped?: boolean;
  /** Drawn with a ✕ and the error colour. */
  readonly failed?: boolean;
  /** The line shown under the chart while this bar is pointed at, focused or tapped; `\n` starts a second line. */
  readonly readout: string;
  /** A tag the caller can dim everything else by (`dimGroup`). */
  readonly group?: string;
  /** Drawn dimmed whatever else is pointed at: the caller leaves this bar out of what it counts. */
  readonly dim?: boolean;
}

export interface TimelineLane {
  readonly key: string;
  readonly label: string;
  /** The name where the lane's name sits above its bars on a narrow chart, when the full one is too long for the width. */
  readonly short?: string;
  /** The full name for a hover and a screen reader, when `label` is a cut one. */
  readonly title?: string;
  readonly bars: readonly TimelineBar[];
  /** How many steps the name is set in, for a lane that sits under another (a helper under its lead). */
  readonly indent?: number;
  /** Makes the name a button that does this (open the thing the lane is of). */
  readonly onOpen?: () => void;
}

const inside = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

export const windowSpan = (window: TimelineWindow): number => window.to - window.from;

/** The window kept on the axis and no narrower than `minSpan` (nor wider than the axis). */
export function clampWindow(window: TimelineWindow, length: number, minSpan: number): TimelineWindow {
  if (!(length > 0)) return { from: 0, to: 0 };
  const span = inside(windowSpan(window), Math.min(minSpan, length), length);
  const from = inside(window.from, 0, length - span);
  return { from, to: from + span };
}

/** Whole enough to be the Fit view: within a thousandth of the axis. */
export const isWhole = (window: TimelineWindow, length: number): boolean =>
  !(length > 0) || (window.from <= length * 0.001 && window.to >= length * 0.999);

/** Zoom by `factor` (below 1 zooms in) keeping the point at `anchor` (0 to 1 across the window) where it is. */
export function zoomWindow(
  window: TimelineWindow,
  length: number,
  factor: number,
  minSpan: number,
  anchor = 0.5,
): TimelineWindow {
  const span = windowSpan(window);
  const point = window.from + span * anchor;
  const next = span * factor;
  return clampWindow({ from: point - next * anchor, to: point + next * (1 - anchor) }, length, minSpan);
}

/** Move by `delta` along the axis, staying on it. */
export function panWindow(window: TimelineWindow, length: number, delta: number): TimelineWindow {
  const span = windowSpan(window);
  const from = inside(window.from + delta, 0, Math.max(0, length - span));
  return { from, to: from + span };
}

/** The same width, centred on `point`. */
function centreWindow(window: TimelineWindow, length: number, point: number): TimelineWindow {
  return panWindow(window, length, point - (window.from + window.to) / 2);
}

/** A bar's own window: a little wider than the bar so its edges show, never narrower than `minSpan` or 2% of the axis. */
export function windowOnBar(bar: Pick<TimelineBar, 'from' | 'to'>, length: number, minSpan: number): TimelineWindow {
  const span = Math.max((bar.to - bar.from) * 1.6, minSpan, length * 0.02);
  const middle = (bar.from + bar.to) / 2;
  return clampWindow({ from: middle - span / 2, to: middle + span / 2 }, length, minSpan);
}

/**
 * A pinch: the fingers started `startDistance` apart and are now `distance` apart, so the window is the one the gesture
 * started with, scaled by that ratio about the point (0 to 1 across the window) between them.
 */
export function pinchWindow(
  start: TimelineWindow,
  length: number,
  startDistance: number,
  distance: number,
  anchor: number,
  minSpan: number,
): TimelineWindow {
  if (!(startDistance > 0) || !(distance > 0)) return start;
  return zoomWindow(start, length, startDistance / distance, minSpan, anchor);
}

/** What one wheel step zooms by: a flick in is a fraction, a flick out its inverse; a huge delta is capped. */
export const wheelFactor = (deltaY: number): number => Math.exp(inside(deltaY, -240, 240) * 0.0025);

/** Where the overview strip was pressed (0 to 1) as the middle of a window, keeping the grabbed point when inside it. */
export function dragOverview(
  window: TimelineWindow,
  length: number,
  fraction: number,
  grab: number | undefined,
): TimelineWindow {
  return centreWindow(window, length, fraction * length - (grab ?? 0));
}

/** How far into the window (as an offset from its middle) a press landed, when it landed inside it. */
export function grabOffset(window: TimelineWindow, length: number, fraction: number): number | undefined {
  const point = fraction * length;
  if (point < window.from || point > window.to) return undefined;
  return point - (window.from + window.to) / 2;
}

/** A lane's bars in the order of their start (then their end), which is the order the arrow keys walk. */
export const orderedBars = (bars: readonly TimelineBar[]): readonly TimelineBar[] =>
  [...bars].sort((a, b) => a.from - b.from || a.to - b.to);

/**
 * The row of each bar (in the order given, which must be `orderedBars`): a bar goes in the first row whose last bar has
 * ended, so overlapping bars (commands left running beside each other) are stacked and never drawn over one another.
 */
export function packRows(bars: readonly TimelineBar[]): readonly number[] {
  const ends: number[] = [];
  return bars.map(bar => {
    let row = ends.findIndex(end => end <= bar.from);
    if (row === -1) row = ends.length;
    ends[row] = bar.to;
    return row;
  });
}

/** What the strip over the whole length needs of a bar: where it is and how it looks. */
export type OverviewBar = Pick<TimelineBar, 'from' | 'to' | 'tone' | 'striped'>;

/** One block of the strip over the whole length: `x` and `width` are in thousandths of it. */
export interface OverviewBlock {
  readonly x: number;
  readonly width: number;
  readonly tone: string;
  readonly striped: boolean;
  /** Drawn a shade lighter: a block of the same look as the one before it, so bars that touch stay told apart. */
  readonly alt: boolean;
}

/**
 * The strip over the whole length, in at most about a thousand blocks however many bars there are: neighbours of one
 * look that touch or sit under a thousandth wide are merged, and nothing is drawn narrower than a thousandth.
 */
export function overviewBlocks(bars: readonly OverviewBar[], length: number): readonly OverviewBlock[] {
  if (!(length > 0)) return [];
  const blocks: { x: number; end: number; tone: string; striped: boolean; alt: boolean }[] = [];
  for (const bar of bars) {
    const x = (inside(bar.from, 0, length) / length) * 1000;
    const end = (inside(bar.to, 0, length) / length) * 1000;
    if (end <= x) continue;
    const striped = bar.striped === true;
    const last = blocks.at(-1);
    const same = last !== undefined && last.tone === bar.tone && last.striped === striped;
    // Only a sliver joins its neighbour; a bar with width of its own is a block, a shade apart from the one it touches.
    if (same && end - x < 1 && x - last.end < 1) {
      last.end = Math.max(last.end, end);
      continue;
    }
    blocks.push({ x, end, tone: bar.tone, striped, alt: same && !last.alt });
  }
  return blocks.map(block => ({
    x: block.x,
    width: Math.max(1, block.end - block.x),
    tone: block.tone,
    striped: block.striped,
    alt: block.alt,
  }));
}

/**
 * Which axis labels to leave out so no two touch: `boxes` are the labels as drawn (left and right edge in pixels, in order),
 * `gap` the clear space wanted between two. The first and the last always stay; the others are kept from the left while they
 * clear the one before and the last. Measured widths, not a fixed "every other".
 */
export function droppedTicks(
  boxes: readonly { readonly left: number; readonly right: number }[],
  gap: number,
): readonly number[] {
  const last = boxes.at(-1);
  const first = boxes[0];
  if (first === undefined || last === undefined || boxes.length < 3) return [];
  const dropped: number[] = [];
  let end = first.right;
  boxes.forEach((box, index) => {
    if (index === 0 || index === boxes.length - 1) return;
    if (box.left >= end + gap && box.right + gap <= last.left) end = box.right;
    else dropped.push(index);
  });
  return dropped;
}

/** The offsets the axis labels, spread evenly across the window, `count + 1` of them. */
export const axisTicks = (window: TimelineWindow, count: number): readonly number[] =>
  Array.from({ length: count + 1 }, (_, index) => window.from + (windowSpan(window) * index) / count);

/** Below this many pixels a bar carries no words (it keeps its ✕ when it failed and there is room for one). */
const MIN_LABEL_PX = 44;
const MIN_MARK_PX = 14;

/** About how wide a character is, for a bar that shows a name whole or not at all (a pessimistic figure, plus the bar's padding). */
const CHAR_PX = 7;
const PAD_PX = 12;

/**
 * What a bar of `px` pixels says on itself: its words, a ✕ alone, or nothing. `0` means "not measured yet": the words. A `whole`
 * bar never says a cut name: what does not fit by that estimate is left out (its readout and the table name it).
 */
export function barText(bar: Pick<TimelineBar, 'label' | 'short' | 'failed' | 'whole'>, px: number): string {
  const mark = bar.failed === true ? '✕ ' : '';
  if (bar.whole === true && px > 0) {
    const fits = (text: string): boolean => (mark + text).length * CHAR_PX + PAD_PX <= px;
    if (fits(bar.label)) return `${mark}${bar.label}`;
    if (bar.short !== undefined && fits(bar.short)) return `${mark}${bar.short}`;
    return bar.failed === true && px >= MIN_MARK_PX ? '✕' : '';
  }
  if (px <= 0 || px >= 110) return `${mark}${bar.label}`;
  if (px >= MIN_LABEL_PX) return `${mark}${bar.short ?? bar.label}`;
  return bar.failed === true && px >= MIN_MARK_PX ? '✕' : '';
}

/** The index a key walks to: Home and End are the ends, an arrow steps from `current` (or starts at `first` with no cursor yet). */
export function stepIndex(count: number, current: number, key: string, first: number): number {
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (current < 0) return inside(first, 0, count - 1);
  return inside(current + (key === 'ArrowRight' ? 1 : -1), 0, count - 1);
}

/** A bar narrower than this tells a person nothing about itself. */
const THIN_PX = 3;
/** The chart says "too many to read" when most of at least this many bars on screen are thin. */
export const CROWDED_FROM = 40;

/** How many of the bars in the window are too thin to carry a word or be told apart, and how many are in it. */
export function crowding(
  bars: readonly TimelineBar[],
  window: TimelineWindow,
  lanePx: number,
): { readonly thin: number; readonly all: number } {
  const span = windowSpan(window);
  if (!(span > 0) || !(lanePx > 0)) return { thin: 0, all: 0 };
  let thin = 0;
  let all = 0;
  for (const bar of bars) {
    if (bar.to <= window.from || bar.from >= window.to) continue;
    all += 1;
    if (((bar.to - bar.from) / span) * lanePx < THIN_PX) thin += 1;
  }
  return { thin, all };
}

/** The window moved the least that shows `bar` whole (or as much of it as fits). */
export function revealBar(
  window: TimelineWindow,
  length: number,
  bar: Pick<TimelineBar, 'from' | 'to'>,
): TimelineWindow {
  if (bar.from >= window.from && bar.to <= window.to) return window;
  const span = windowSpan(window);
  const from = bar.from < window.from ? bar.from : Math.max(window.from, bar.to - span);
  return panWindow(window, length, from - window.from);
}

/**
 * What a screen reader hears for a lane before it walks it: how many bars, and the longest few (`formatSpan` spells a
 * length). The same numbers are in the lists on the page, so nothing is said here that is not written there.
 */
export function laneSummary(
  lane: Pick<TimelineLane, 'label' | 'title' | 'bars'>,
  formatSpan: (length: number) => string,
  top = 3,
): string {
  const count = lane.bars.length;
  const name = lane.title ?? lane.label;
  if (count === 0) return `${name}: no bars.`;
  const longest = [...lane.bars]
    .sort((a, b) => b.to - b.from - (a.to - a.from))
    .slice(0, top)
    .map(bar => `${bar.label}, ${formatSpan(bar.to - bar.from)}`);
  return `${name}: ${String(count)} ${count === 1 ? 'bar' : 'bars'}. Longest: ${longest.join('; ')}. Arrow keys walk the bars, Enter zooms to one.`;
}
