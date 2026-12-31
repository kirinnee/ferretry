import type { ChartBlock } from 'durian-markdown';
import { ChartPart } from 'durian-markdown/react/chart';
import 'durian-markdown/chart-styles.css';
import { DrawnInTurn, useSameBlock } from './drawn-in-turn.tsx';

/**
 * DURIAN'S CHART, with its drawing engine and its stylesheet: a chunk of its own, asked for by the first text that holds a ```chart. It draws SVG
 * from numbers and words: no canvas, no library of its own, no HTML string, no address asked. Its formulas are read again here for every setting
 * of its sliders and every step, so it is drawn in its turn (`drawn-in-turn.tsx`).
 */
export default function LateChart({ block: given }: { readonly block: ChartBlock }) {
  const block = useSameBlock(given, ({ chart, initial, llm }) => [chart, initial, llm]);
  return (
    <DrawnInTurn of={block} what="chart">
      <ChartPart block={block} />
    </DrawnInTurn>
  );
}
