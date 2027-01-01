import type { Block, ChartBlock } from 'durian-markdown';

/**
 * WHICH CHART IS SHOWN AS THE CODE IT IS. How much one may hold is Durian's own to say (its caps for text nobody reviewed, `parse-message.ts`);
 * its formulas are evaluated in the Durian worker, which is ended after its time.
 */
/** The kinds Durian's chart draws. Any other word is no chart: Durian would draw an empty box. */
const KINDS: ReadonlySet<unknown> = new Set([
  ...['bar', 'line', 'area', 'scatter', 'bubble', 'radar', 'pie', 'doughnut', 'polar', 'candlestick', 'heatmap'],
]);

const written = (block: ChartBlock): { readonly kind?: unknown; readonly layout?: unknown } =>
  (block.chart ?? {}) as object;

/** Whether a chart is NOT drawn: it did not read as a chart, or it holds no series (Durian would draw empty axes). */
export function undrawnChart(block: Block): boolean {
  if (block.type !== 'chart') return false;
  const { kind, layout } = written(block);
  const drawable = layout === 'calculator' || (KINDS.has(kind) && block.initial.series.length > 0);
  return block.initial.error !== undefined || !drawable;
}
