import { COMING_DRAWING_ATTRIBUTE } from '@ferretry/app';
import type { AnimationBlock, ChartBlock, DiagramBlock, DrawnPart } from 'durian-markdown';
import { lazyPiece } from '../lazy-piece.tsx';

/** The place of a drawing on its way: it says so, because what stands under it moves when it is there (`still-coming.ts` of the app). */
const LATER = <span className="fy-hm-later" {...{ [COMING_DRAWING_ATTRIBUTE]: '' }} />;

/** A part whose drawing comes with a chunk of its own (`late-parts.tsx`): its place is kept while the first one of a page is on its way. */
export const LatePart = lazyPiece<{ readonly block: DrawnPart }>(() => import('./late-parts.tsx'), {
  fallback: LATER,
  what: 'this drawing',
});

/** Durian's chart, the same way (`late-chart.tsx`). */
export const LateChart = lazyPiece<{ readonly block: ChartBlock }>(() => import('./late-chart.tsx'), {
  fallback: LATER,
  what: 'this chart',
});

/** Durian's animation, the same way (`late-animation.tsx`). */
export const LateAnimation = lazyPiece<{ readonly block: AnimationBlock }>(() => import('./late-animation.tsx'), {
  fallback: LATER,
  what: 'this animation',
});

/** Durian's state, class and ER diagrams, the same way (`late-diagram.tsx`). */
export const LateDiagram = lazyPiece<{ readonly block: DiagramBlock }>(() => import('./late-diagram.tsx'), {
  fallback: LATER,
  what: 'this diagram',
});
