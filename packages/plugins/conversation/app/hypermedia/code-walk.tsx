import type { CodeWalkBlock } from 'durian-markdown';
import { CodeWalkPart } from 'durian-markdown/react/strict';
import { useMemo } from 'react';

/**
 * DURIAN'S CODE WALK: code and a note for each step of it. Its notes are React children, no HTML string. Durian reads the steps once, when the
 * drawing is made, so another walk in the same place (the next version of a text) is another drawing, never the old code under new notes.
 *
 * Only a walk whose files are written in the fence reaches this: a text here has no repository, and one that names a file of one is the code it
 * is (`parse-message.ts`).
 */
export function CodeWalk({ block }: { readonly block: CodeWalkBlock }) {
  const { steps, walkFiles } = block;
  const said = useMemo(() => JSON.stringify([steps, walkFiles]), [steps, walkFiles]);
  return <CodeWalkPart block={block} key={said} />;
}
