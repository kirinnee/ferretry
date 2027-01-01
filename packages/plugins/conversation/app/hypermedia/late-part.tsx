import type { AnimationBlock, ChartBlock, DiagramBlock, DrawnPart } from 'durian-markdown';
import { lazyPiece } from '../lazy-piece.tsx';

/** A part whose drawing comes with a chunk of its own (`late-parts.tsx`): its place is kept while the first one of a page is on its way. */
export const LatePart = lazyPiece<{ readonly block: DrawnPart }>(() => import('./late-parts.tsx'), {
  fallback: <span className="fy-hm-mermaid-later" />,
  what: 'this drawing',
});

/** Durian's chart, the same way (`late-chart.tsx`). */
export const LateChart = lazyPiece<{ readonly block: ChartBlock }>(() => import('./late-chart.tsx'), {
  fallback: <span className="fy-hm-mermaid-later" />,
  what: 'this chart',
});

/** Durian's animation, the same way (`late-animation.tsx`). */
export const LateAnimation = lazyPiece<{ readonly block: AnimationBlock }>(() => import('./late-animation.tsx'), {
  fallback: <span className="fy-hm-mermaid-later" />,
  what: 'this animation',
});

/** Durian's state, class and ER diagrams, the same way (`late-diagram.tsx`). */
export const LateDiagram = lazyPiece<{ readonly block: DiagramBlock }>(() => import('./late-diagram.tsx'), {
  fallback: <span className="fy-hm-mermaid-later" />,
  what: 'this diagram',
});
