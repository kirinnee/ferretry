/**
 * ONE PROVED REFERENCE, DRAWN: its icon, its name, and the link round both. Both readers draw this (the shell's `Markdown` and the chat's
 * hypermedia), so a reference looks and is read out the same in a message, an item, a topic and a task. Whoever draws it has proved it first
 * and hands over where it leads; a reference inside code is not drawn here, because code shows its letters and nothing else.
 */
import type { ComponentPropsWithoutRef } from 'react';
import { useAddressesStay } from '../links/own-pages.tsx';
import { ICONS } from '../shell/icons.tsx';
import { REFERENCE_ORIGIN_ATTRIBUTE, type ResolvedReference, referenceIdentity } from './grammar.ts';
import { REFERENCE_KINDS, type ReferenceKindName, referenceFace, referenceKindName } from './reference-kinds.ts';

/** The icon of a kind, as high as the letters beside it and in their colour; silent for a screen reader. */
function ReferenceMark({ kind }: { readonly kind: ReferenceKindName }) {
  const { icon, solid } = REFERENCE_KINDS[kind];
  const Glyph = ICONS[icon];
  if (Glyph === undefined) return null;
  return (
    <Glyph
      aria-hidden="true"
      className="mr-[0.22em] inline-block align-[-0.125em]"
      data-reference-mark={kind}
      focusable="false"
      size="0.95em"
      strokeWidth={2.2}
      {...(solid ? { fill: 'currentColor', stroke: 'none' } : {})}
    />
  );
}

export function ReferenceLink({
  target,
  text,
  ...link
}: Omit<ComponentPropsWithoutRef<'a'>, 'children'> & {
  /** What was proved. */
  readonly target: ResolvedReference;
  /** The token as it was written, or the name its proof gave it (a sent file's). */
  readonly text: string;
}) {
  const { unsaid, head, tail } = referenceFace(text, useAddressesStay());
  const kind = referenceKindName(target);
  return (
    <a
      {...{ [REFERENCE_ORIGIN_ATTRIBUTE]: referenceIdentity(target) }}
      {...(unsaid === '' ? {} : { 'aria-label': `${REFERENCE_KINDS[kind].word} ${head}${tail}` })}
      {...link}
    >
      <span className="whitespace-nowrap">
        <ReferenceMark kind={kind} />
        {unsaid === '' ? null : (
          <span className="text-[0px] tracking-[0px]" data-reference-unsaid="">
            {unsaid}
          </span>
        )}
        {head}
      </span>
      {tail}
    </a>
  );
}
