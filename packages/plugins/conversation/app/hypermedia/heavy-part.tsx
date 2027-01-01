import type { Block } from 'durian-markdown';
import { type ReactNode, useState } from 'react';
import { heavyOf, heavyWords } from '../../contract/heavy-drawings.ts';
import { DrawnNearScreen } from './near-screen.tsx';

/** A chart or an animation: drawn when it comes near the screen, or, when it would hold the page (`contract/heavy-drawings.ts`), a line that says how big it is and a press that draws it. */
export function DrawnUnlessHeavy({
  block,
  children,
}: {
  readonly block: Block;
  readonly children: ReactNode;
}) {
  const [asked, setAsked] = useState(false);
  const heavy = heavyOf(block);
  if (heavy === undefined || asked) return <DrawnNearScreen>{children}</DrawnNearScreen>;
  return (
    <div className="fy-hm-heavy" data-fy-heavy={heavy.what}>
      <span>{heavyWords(heavy)}</span>
      <button className="btn btn-s" onClick={() => setAsked(true)} type="button">
        Draw it
      </button>
    </div>
  );
}
