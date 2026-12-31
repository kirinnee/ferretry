import { type ProseProps, ReferenceSurfaceProvider, useReferenceSurface } from '@ferretry/app';
import { useMemo } from 'react';
import { HypermediaDocument, HypermediaProse } from './hypermedia-prose.tsx';
import { useWarmedDurianReader } from './use-durian-reading.ts';

/**
 * What Conversation hands the shell as `shell.prose`: this, for a surface that is not the chat's (the agenda). A plain
 * function, because the shell calls it as a view; `copyable` and `demoteHeadings` are Markdown's and a part has its own
 * copy, so they are not read. Headings are the surface's to restyle (`.dh-doc h1…h6`), as the agenda card does.
 */
export function ProvidedProse({
  postProcessing,
  typed,
  ...own
}: ProseProps & {
  /** What a person typed, where `text` is made of it for the reader (`as-typed.ts`). */
  readonly typed?: string;
}) {
  // A Work view is entered: the worker that reads its text is started now, if it is not already (the app also does at idle).
  useWarmedDurianReader();
  // The door for a drawing of another kind than Durian's is the chat's alone, whatever this stands in.
  const { fences: _door, ...lent } = useReferenceSurface();
  // biome-ignore lint/correctness/useExhaustiveDependencies: what the surface lends, one by one: `lent` itself is a new object each time
  const surface = useMemo(() => lent, Object.values(lent));
  return (
    <ReferenceSurfaceProvider surface={surface}>
      {/* Asked FIRST: a stranger's `<voice>`, and one a person typed, is the text it is: nothing is cut out of it as a spoken line, and no plugin is handed it. */}
      {own.strangers === undefined && typed === undefined ? (
        <HypermediaProse {...own} {...(postProcessing === undefined ? {} : { plugins: postProcessing })} />
      ) : (
        <HypermediaDocument {...own} {...(typed === undefined ? {} : { typed })} />
      )}
    </ReferenceSurfaceProvider>
  );
}
