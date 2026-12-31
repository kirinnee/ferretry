import { type ProseProps, type ReferenceFences, ReferenceSurfaceProvider, useReferenceSurface } from '@ferretry/app';
import { type ReactNode, useMemo } from 'react';
import { DIAGRAM_FENCES } from '../render/diagram-door.tsx';
import { PAGE_FENCES } from '../render/page-fences.ts';
import { HypermediaDocument, HypermediaProse } from './hypermedia-prose.tsx';
import { useWarmedDurianReader } from './use-durian-reading.ts';

/**
 * What Conversation hands the shell as `shell.prose`: this, for a surface that is not the chat's (the agenda). A plain
 * function, because the shell calls it as a view; `copyable` and `demoteHeadings` are Markdown's and a part has its own
 * copy, so they are not read. Headings are the surface's to restyle (`.dh-doc h1…h6`), as the agenda card does.
 */
export function ProvidedProse({ postProcessing, illustrations, ...own }: ProseProps) {
  // A Work view is entered: the worker that reads its text is started now, if it is not already (the app also does at idle).
  useWarmedDurianReader();
  const fences = illustrations === 'diagrams' ? DIAGRAM_FENCES : illustrations === true ? PAGE_FENCES : undefined;
  // Asked FIRST: a stranger's text is lent the door for diagrams or none, never a page's. Its `<voice>` is the text it is: nothing is cut out of it as
  // a spoken line, and no plugin is handed it.
  if (own.strangers !== undefined)
    return (
      <PageDoor fences={fences === DIAGRAM_FENCES ? fences : undefined}>{<HypermediaDocument {...own} />}</PageDoor>
    );
  const prose = <HypermediaProse {...own} {...(postProcessing === undefined ? {} : { plugins: postProcessing })} />;
  return <PageDoor fences={fences}>{prose}</PageDoor>;
}

/** A page that asked to draw illustrations is lent a narrower door, on top of the surface it already has (never the chat's door). */
function PageDoor({
  fences,
  children,
}: {
  readonly fences: ReferenceFences | undefined;
  readonly children: ReactNode;
}) {
  const surface = useReferenceSurface();
  const lent = useMemo(() => (fences === undefined ? surface : { ...surface, fences }), [surface, fences]);
  return <ReferenceSurfaceProvider surface={lent}>{children}</ReferenceSurfaceProvider>;
}
