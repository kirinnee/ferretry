/**
 * THE DOOR OF A TEXT THAT ANYBODY MAY HAVE WRITTEN (a file of a project, a pull request's text): a diagram and a chart, and nothing else. Both are made of
 * words and numbers by our own renderers, in our own colours. No markup and no picture of the author's: one could look like a part of the app.
 *
 * ONLY A FEW DRAW BY THEMSELVES. A diagram may take 15 seconds to make and nothing bounds what it costs the processor (docs/fy-render.md), so whoever writes
 * twenty of them would hold the reader's phone. {@link FEW} of all that are on the page draw; each one more stands as the code it is, with a button.
 */
import type { ReferenceFences } from '@ferretry/app';
import { type ReactNode, useLayoutEffect, useState } from 'react';
import { fyRenderFences } from './fences.tsx';
import { narrowerDoor } from './page-fences.ts';

/** How many draw by themselves on one page, over all its texts. */
export const FEW = 4;

/** How many of them stand on the page now. */
let standing = 0;

function OneOfAFew({
  what,
  source,
  children,
}: {
  readonly what: 'diagram' | 'chart';
  readonly source: string;
  readonly children: ReactNode;
}) {
  const [drawn, setDrawn] = useState(false);
  // Before the first paint, so one that may draw is never seen as code. A place is given back when the text leaves the page.
  useLayoutEffect(() => {
    if (standing >= FEW) return undefined;
    standing += 1;
    setDrawn(true);
    return () => {
      standing -= 1;
    };
  }, []);
  if (drawn) return children;
  // The button stands over the code: the picture comes where it was pressed. Under a long code it would come above the screen, as if nothing had happened.
  return (
    <div data-diagram-waits={what}>
      <button className="kt-btn" onClick={() => setDrawn(true)} type="button">
        Draw this {what}
      </button>
      <pre className="fy-hm-mermaid-source">
        <code>{source}</code>
      </pre>
    </div>
  );
}

const chatDoor = fyRenderFences();

/** Module-level: it must be stable. */
export const DIAGRAM_FENCES: ReferenceFences = narrowerDoor((argument, block) => {
  if (block.type !== 'mermaid' && block.type !== 'chart') return null;
  const mermaid = block.type === 'mermaid';
  return (
    <OneOfAFew source={mermaid ? block.payload : block.source} what={mermaid ? 'diagram' : 'chart'}>
      {chatDoor.draw(argument)}
    </OneOfAFew>
  );
});
