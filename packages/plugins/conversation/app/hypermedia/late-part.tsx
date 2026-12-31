import type { DrawnPart } from 'durian-markdown';
import { lazyPiece } from '../lazy-piece.tsx';

/** A part whose drawing comes with a chunk of its own (`late-parts.tsx`): its place is kept while the first one of a page is on its way. */
export const LatePart = lazyPiece<{ readonly block: DrawnPart }>(() => import('./late-parts.tsx'), {
  fallback: <span className="fy-hm-mermaid-later" />,
  what: 'this drawing',
});
