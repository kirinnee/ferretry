/**
 * THE NUMBER OF A FILE, drawn small beside its name or on its picture: `1`, `2`, `3` (see `picture-numbers.ts`). Nothing for a file
 * that carries no number (one sent before numbers, or by another way).
 */

import { labelOf, numberOfName } from './picture-numbers.ts';

export function NumberPill({ filename }: { readonly filename: string }) {
  const held = numberOfName(filename);
  if (held === undefined) return null;
  return (
    <span
      aria-label={labelOf(held.kind, held.number)}
      className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-accent px-1 text-meta font-semibold leading-none text-accent-fg"
      data-attachment-number={held.number}
      role="img"
    >
      {held.number}
    </span>
  );
}
