import type { DrawnPart } from 'durian-markdown';
import { ALL_PARTS } from 'durian-markdown/react';
import 'durian-markdown/late-styles.css';
import type { ComponentType } from 'react';

/**
 * DURIAN'S OWN DRAWING OF THE PARTS IT KEEPS IN FOLDERS OF THEIR OWN, with their stylesheet: one chunk, asked for by the first text that holds one
 * (`late-part.tsx`), so a chat with none of them loads nothing. `ALL_PARTS` is only those (`LATE_PARTS` in `../vite-durian.ts`). Every one is a
 * React tree of text and shapes: no HTML string, no address asked.
 */
export default function LateParts({ block }: { readonly block: DrawnPart }) {
  const Drawing = ALL_PARTS[block.type] as ComponentType<{ readonly block: DrawnPart }>;
  return <Drawing block={block} />;
}
