import type { AnimationBlock, Block, ChartBlock } from 'durian-markdown';

/**
 * WHAT IS DRAWN BY ITSELF. Durian lays a chart and an animation out on the page's own thread, every step at once, and its own caps let through what
 * holds a page for a minute (measured in Chrome: four pies of 1,000 values with 20 steps, 64 seconds). So ONE that would hold a page four times slower
 * than a computer for more than about two seconds is not drawn by itself: a line in its place says how big it is, and a press draws it
 * (`heavy-part.tsx`). Each is asked alone; many of them in one text are drawn one after the other as they come near the screen (`near-screen.tsx`).
 * TAKE THIS OUT when Durian draws such a one in pieces.
 */
/** The values of a chart. A round one costs more for each: it finds a place beside itself for every word. */
const CHART_VALUES = 600;
const ROUND_VALUES = 250;
const ROUND: ReadonlySet<unknown> = new Set(['pie', 'doughnut', 'polar', 'radar']);
/** What one step adds to a chart's first drawing, as a part of it: each is laid out to find the room they all need, and not painted. */
const STEP_SHARE = 1 / 4;
/** The things of an animation, times its steps. */
const ANIMATION_THINGS = 900;

/** How big a drawing is that waits for a press. */
export interface Heavy {
  /** The values of a chart, the things of an animation. */
  readonly holds: number;
  readonly steps: number;
}
function sizeOfChart({ chart, initial }: ChartBlock): Heavy {
  const steps: unknown = (chart as { readonly steps?: unknown } | null)?.steps;
  return {
    holds: initial.series.reduce((sum, each) => sum + each.data.length, 0),
    steps: Array.isArray(steps) ? steps.length : 0,
  };
}

/** Its things are the lines before its first step and the values of its lists: the count Durian itself makes before it lays one out. */
function sizeOfAnimation({ anim }: AnimationBlock): Heavy {
  const lines = anim.head.split('\n').filter(line => line.trim() !== '' && !/^\s*(?:#|\/\/)/u.test(line));
  const values = lines.reduce((sum, line) => sum + line.split(',').length - 1, 0);
  return { holds: lines.length + values, steps: anim.steps.length };
}

/** How big a chart or an animation is that waits for a press; nothing when it is drawn by itself. */
export function heavyOf(block: Block): Heavy | undefined {
  if (block.type === 'chart') {
    const size = sizeOfChart(block);
    const most = ROUND.has((block.chart as { readonly kind?: unknown } | null)?.kind) ? ROUND_VALUES : CHART_VALUES;
    return size.holds * (1 + size.steps * STEP_SHARE) > most ? size : undefined;
  }
  if (block.type !== 'animation') return undefined;
  const size = sizeOfAnimation(block);
  return size.holds * Math.max(1, size.steps) > ANIMATION_THINGS ? size : undefined;
}
