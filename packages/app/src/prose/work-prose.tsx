import { useMemo } from 'react';
import {
  type ReferenceSurface,
  ReferenceSurfaceProvider,
  useReferenceSurface,
} from '../references/reference-surface.tsx';
import { type ProseTerm, ProseView } from './prose-view.tsx';

/**
 * THE ONE PROSE RENDERER FOR WORK TEXT: an agenda item's body and tabs, a topic page's tabs, a task's brief, spec,
 * clarifications and progress. It is the shell's `ProseView`, so it is drawn by Conversation's Durian hypermedia — the
 * same grammar, the same proof before a link, the same click behaviour as the chat — and by the shell's Markdown while
 * that chunk loads or where it may not draw. There is no second grammar: a surface that shows Work text imports this
 * and nothing else.
 *
 * NO DOOR IS LENT, WHEREVER IT SITS (docs/fy-render.md): a fence that needs one (`fy-render`, a chart, a diagram) stays
 * code, never a hole. The door belongs to the chat's own surface, and a React context reaches every descendant, a portal
 * included, so a Work text drawn inside the ferret-side drawer would otherwise inherit the chat's. This view therefore
 * sets its OWN surface: what the reader above proved and may open, with the fence capability removed.
 *
 * The wrapper only fixes the box: it may shrink inside a flex row and breaks a long word, so a phone never scrolls the
 * page sideways.
 */
export function WorkProse({
  text,
  className,
  terms,
  onShown,
}: {
  readonly text: string;
  readonly className?: string;
  /** The task's glossary: each use of a term in this text is a term the reader can ask about (Conversation's view draws it). */
  readonly terms?: readonly ProseTerm[];
  /** Told the text that is on screen (`ProseProps.onShown`). */
  readonly onShown?: (text: string) => void;
}) {
  const inherited = useReferenceSurface();
  const surface = useMemo<ReferenceSurface>(() => {
    const { fences: _door, ...rest } = inherited;
    return rest;
  }, [inherited]);
  return (
    <ReferenceSurfaceProvider surface={surface}>
      <ProseView
        className={`fy-work-prose min-w-0 max-w-full break-words ${className ?? ''}`.trim()}
        {...(terms === undefined ? {} : { terms })}
        {...(onShown === undefined ? {} : { onShown })}
        text={text}
      />
    </ReferenceSurfaceProvider>
  );
}
