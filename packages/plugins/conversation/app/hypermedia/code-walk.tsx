import type { CodeWalkBlock } from 'durian-markdown';
import { CodeWalkPart } from 'durian-markdown/react/strict';
import { useMemo } from 'react';

/**
 * Whether a line of code would be nowhere. A step that stands still shows its whole file, with what is outside its lines in a fold that opens. Steps
 * that move into one another show their own lines and no fold, so a line in none of them is not on the page.
 */
function hidesLines({ steps, walkFiles }: CodeWalkBlock): boolean {
  const folded = new Set<string>();
  const shown = new Map<string, Set<number>>();
  for (const [at, { animated, key, lines }] of steps.entries()) {
    if (!animated && steps[at + 1]?.animated !== true) folded.add(key);
    const [from, to] = lines ?? [1, 0];
    const seen = shown.get(key) ?? new Set<number>();
    for (let line = from; line <= to; line++) seen.add(line);
    shown.set(key, seen);
  }
  return Object.entries(walkFiles).some(
    ([key, text]) =>
      !folded.has(key) &&
      (text ?? '').split('\n').some((line, at) => line.trim() !== '' && shown.get(key)?.has(at + 1) !== true),
  );
}

/**
 * DURIAN'S CODE WALK: code and a note for each step of it. Its notes are React children, no HTML string. Durian reads the steps once, when the
 * drawing is made, so another walk in the same place (the next version of a text) is another drawing, never the old code under new notes.
 *
 * Only a walk whose files are written in the fence, and that shows each word of it, reaches this; any other is the code it is
 * (`parse-message.ts`). One that would move past a line of code nobody sees ({@link hidesLines}) stands still, as with Durian's own `animate=off`.
 */
export function CodeWalk({ block }: { readonly block: CodeWalkBlock }) {
  const { steps, walkFiles } = block;
  const said = useMemo(() => JSON.stringify([steps, walkFiles]), [steps, walkFiles]);
  const drawn = useMemo(
    () => (hidesLines(block) ? { ...block, steps: steps.map(step => ({ ...step, animated: false })) } : block),
    [block, steps],
  );
  return <CodeWalkPart block={drawn} key={said} />;
}
