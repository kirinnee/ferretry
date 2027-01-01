import type { DiagramBlock } from 'durian-markdown';
import { DiagramPart } from 'durian-markdown/react/diagram';
import { compileScene } from 'durian-markdown/scene';
import 'durian-markdown/diagram-styles.css';
import { useMemo } from 'react';
import { DrawnInTurn, useSameBlock } from './drawn-in-turn.tsx';
import { HypermediaCode } from './slots.tsx';

/** Whether the engine can lay the diagram out: it says what is wrong in it, or gives up past the work one drawing may take. */
function drawable({ anim }: DiagramBlock): boolean {
  try {
    return compileScene(anim.head, anim.steps, anim.base, anim.info).errors.length === 0;
  } catch {
    return false;
  }
}

function Drawing({ block }: { readonly block: DiagramBlock }) {
  const drawn = useMemo(() => drawable(block), [block]);
  if (!drawn) return <HypermediaCode lang={block.type} meta="" text={block.body} />;
  // Durian reads its diagram once, when it is made: another one is another drawing.
  return <DiagramPart block={block} key={block.body} />;
}

/**
 * DURIAN'S STATE, CLASS AND ER DIAGRAMS, with the engine that lays them out: a chunk of its own, asked for by the first text that holds one
 * (`late-part.tsx`). Shapes and text: no HTML string, no address asked, no 3D view. The worker reads the diagram's own language and the page lays it
 * out (`durian-shims/diagram-scene.ts`), so it is drawn in its turn (`drawn-in-turn.tsx`), and one that cannot be laid out is the code it is.
 */
export default function LateDiagram({ block: given }: { readonly block: DiagramBlock }) {
  const block = useSameBlock(given, ({ anim, body, llm }) => [anim.info, anim.title, body, llm]);
  return (
    <DrawnInTurn of={block} what="diagram">
      <Drawing block={block} />
    </DrawnInTurn>
  );
}
