import type { AnimationBlock, Block, ChartBlock } from 'durian-markdown';

/**
 * WHAT IS DRAWN BY ITSELF. Durian lays a chart and an animation out on the page's own thread, every step at once, and its own caps let through what
 * holds a page for a minute (measured in Chrome: four pies of 1,000 values with 20 steps, 64 seconds). So ONE that would hold a page four times slower
 * than a computer for more than about two seconds is not drawn by itself: a line in its place says how big it is, and a press draws it
 * (`app/hypermedia/heavy-part.tsx`), and `fy render check` tells who writes it. Each is asked alone; many of them in one text are drawn one after the other as they
 * come near the screen (`app/hypermedia/near-screen.tsx`).
 * TAKE THIS OUT when Durian draws such a one in pieces.
 */
/** The values of a chart, and of the kinds that cost more for each: a candle is four prices, a round chart finds a place beside itself for every word. */
const CHART_VALUES = 600;
const COSTLY_VALUES: ReadonlyMap<unknown, number> = new Map([
  ['scatter', 450],
  ['bubble', 450],
  ['candlestick', 300],
  ['pie', 250],
  ['doughnut', 250],
  ['polar', 250],
  ['radar', 250],
]);
/** What one step adds to a chart's first drawing, as a part of it: each is laid out to find the room they all need, and not painted. */
const STEP_SHARE = 1 / 4;
/** The things of an animation (its lines counted with its boxes), times its steps. To find each its place at first costs as much as this many steps. */
const ANIMATION_THINGS = 2_000;
const FIRST_STEPS = 15;

/** How big a drawing is that waits for a press. */
interface Heavy {
  readonly what: 'chart' | 'animation';
  /** The values of a chart, the things of an animation. */
  readonly holds: number;
  readonly steps: number;
}
function sizeOfChart({ chart, initial }: ChartBlock): Heavy {
  const steps: unknown = (chart as { readonly steps?: unknown } | null)?.steps;
  return {
    what: 'chart',
    holds: initial.series.reduce((sum, each) => sum + each.data.length, 0),
    steps: Array.isArray(steps) ? steps.length : 0,
  };
}

/** Its things are the lines before its first step and the values of its lists: the count Durian itself makes before it lays one out. */
function sizeOfAnimation({ anim }: AnimationBlock): Heavy {
  const lines = anim.head.split('\n').filter(line => line.trim() !== '' && !/^\s*(?:#|\/\/)/u.test(line));
  const values = lines.reduce((sum, line) => sum + line.split(',').length - 1, 0);
  return { what: 'animation', holds: lines.length + values, steps: anim.steps.length };
}

/** How big a chart or an animation is that waits for a press; nothing when it is drawn by itself. */
export function heavyOf(block: Block): Heavy | undefined {
  if (block.type === 'chart') {
    const size = sizeOfChart(block);
    const most = COSTLY_VALUES.get((block.chart as { readonly kind?: unknown } | null)?.kind) ?? CHART_VALUES;
    return size.holds * (1 + size.steps * STEP_SHARE) > most ? size : undefined;
  }
  if (block.type !== 'animation') return undefined;
  const size = sizeOfAnimation(block);
  return size.holds * (size.steps + FIRST_STEPS) > ANIMATION_THINGS ? size : undefined;
}

/** What its line says. */
export const heavyWords = ({ what, holds, steps }: Heavy): string =>
  `This ${what} has ${holds.toLocaleString('en-US')} ${what === 'chart' ? 'points' : 'things'}${steps > 1 ? ` in ${String(steps)} steps` : ''} and may take a while.`;
