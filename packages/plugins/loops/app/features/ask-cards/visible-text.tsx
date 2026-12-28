import type { ReactNode } from 'react';
import { visibleParts } from '../../lib/ask-words.ts';

/** Text the owner is asked to approve, drawn whole and wrapped, with every hidden character shown as a marked escape. */
export function VisibleText({ text }: { readonly text: string }): ReactNode {
  return visibleParts(text).map((part, index) =>
    part.escaped ? (
      // The escapes sit between pieces of one string, so the position is the only identity a piece has.
      // biome-ignore lint/suspicious/noArrayIndexKey: parts have no id and never reorder
      <mark className="fy-ask-card__escape" data-escape="" key={index}>
        {part.text}
      </mark>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: parts have no id and never reorder
      <span key={index}>{part.text}</span>
    ),
  );
}
