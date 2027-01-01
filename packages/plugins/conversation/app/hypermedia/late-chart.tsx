import type { ChartBlock } from 'durian-markdown';
import { ChartPart } from 'durian-markdown/react/chart';
import 'durian-markdown/chart-styles.css';
import { heavyOf } from './heavy.ts';
import { DrawnUnlessHeavy } from './heavy-part.tsx';
import { useSameBlock } from './same-block.ts';

/**
 * DURIAN'S CHART, with its drawing engine and its stylesheet: a chunk of its own, asked for by the first text that holds a ```chart. It draws SVG
 * from numbers and words: no canvas, no library of its own, no HTML string, no address asked. Its formulas are read again here for every setting
 * of its sliders and every step.
 */
export default function LateChart({ block: given }: { readonly block: ChartBlock }) {
  const block = useSameBlock(given, same => [same.chart, same.initial, same.llm, heavyOf(same)]);
  return (
    <DrawnUnlessHeavy block={block} what="chart">
      <ChartPart block={block} />
    </DrawnUnlessHeavy>
  );
}
