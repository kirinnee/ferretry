import type { Block, ChartBlock } from 'durian-markdown';

/**
 * WHAT A CHART MAY COST. Its formulas are evaluated in the Durian worker, which is ended after its time, and Durian counts every step of them. What is
 * drawn is drawn on the page's own thread, and a round chart takes about a third of a millisecond for each of its values: so a text's charts are
 * held to a number of values, each one and all together. A chart past it is the code it is, that one alone.
 */
export const CHART_LIMITS = { maxChartPoints: 1_000, maxChartSteps: 12 } as const;

/** What one animation may hold: far more than a reader follows, and few enough to be laid out in about a second (`animation-room.ts` holds them together). */
export const ANIMATION_LIMITS = { maxAnimEntities: 120, maxAnimSteps: 60 } as const;

/** The values the charts of one text may draw together. */
const MAX_TEXT_POINTS = 3_000;

/** The kinds Durian's chart draws. Any other word is no chart: Durian would draw an empty box. */
const KINDS: ReadonlySet<unknown> = new Set([
  ...['bar', 'line', 'area', 'scatter', 'bubble', 'radar', 'pie', 'doughnut', 'polar', 'candlestick', 'heatmap'],
]);

const written = (block: ChartBlock): { readonly kind?: unknown; readonly layout?: unknown; readonly steps?: unknown } =>
  (block.chart ?? {}) as object;

/** The values a chart draws: every step of it is laid out to find the room they all need. */
function pointsOf(block: ChartBlock): number {
  const { steps } = written(block);
  const drawn = block.initial.series.reduce((sum, each) => sum + each.data.length, 0);
  return drawn * Math.max(1, Array.isArray(steps) ? steps.length : 0);
}

/** Tells, chart after chart of one text, whether one is NOT drawn: it did not read as a chart, or it is past what its text may draw. */
export function undrawnCharts(): (block: Block) => boolean {
  let left = MAX_TEXT_POINTS;
  return block => {
    if (block.type !== 'chart') return false;
    const { kind, layout } = written(block);
    if (block.initial.error !== undefined || !(KINDS.has(kind) || layout === 'calculator')) return true;
    const points = pointsOf(block);
    if (points > left) return true;
    left -= points;
    return false;
  };
}
