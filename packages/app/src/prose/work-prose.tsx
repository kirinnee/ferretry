import { useLayoutEffect, useMemo, useRef } from 'react';
import {
  type ReferenceSurface,
  ReferenceSurfaceProvider,
  useReferenceSurface,
} from '../references/reference-surface.tsx';
import { useViewPlace } from '../shell/view-place.tsx';
import { PENDING_PROSE_ATTRIBUTE } from './pending-prose.ts';
import { type ProseTerm, ProseView } from './prose-view.tsx';
import { deviceHeights, type RenderedHeights, textKey } from './rendered-height.ts';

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
 * THE BOX HOLDS ITS HEIGHT WHILE THE TEXT IS READ. The text is read in the Durian worker, as the chat's is (no parser on the
 * page), so a document arrives after the first paint and the plain text drawn meanwhile is another height. The box remembers per
 * device how tall the document was last drawn (`rendered-height.ts`; by its `docKey`, else by its words) and holds that as its minimum height
 * for as long as the text is pending, so a REVISIT shifts nothing; the plain text is drawn in the same box. A document never
 * drawn on this device has no height to hold: its first view on a cold worker may settle once.
 *
 * The box is a block formatting context (`flow-root`): the document's own outer margin stays inside it, so the height it is held at,
 * measured with that margin, is the height the page keeps (a margin that collapsed out of a held box would move what follows).
 *
 * The wrapper only fixes the box: it may shrink inside a flex row and breaks a long word, so a phone never scrolls the
 * page sideways.
 */
export function WorkProse({
  text,
  className,
  terms,
  docKey,
  heights = deviceHeights,
}: {
  readonly text: string;
  readonly className?: string;
  /** The task's glossary: each use of a term in this text is a term the reader can ask about (Conversation's view draws it). */
  readonly terms?: readonly ProseTerm[];
  /** Names this document within its machine (`agenda:A12:why`, `task:F12:brief`), so a rewrite of it keeps the box's height. Absent: the words themselves name it. */
  readonly docKey?: string;
  /** Where this device remembers heights. Absent: the browser's own storage. */
  readonly heights?: RenderedHeights;
}) {
  const inherited = useReferenceSurface();
  const daemon = useViewPlace()?.daemon;
  const surface = useMemo<ReferenceSurface>(() => {
    const { fences: _door, ...rest } = inherited;
    return rest;
  }, [inherited]);
  // The machine is the REAL one this view is drawn for: two machines both hold an `F1`. A view with no machine remembers nothing.
  const memoryKey = useMemo(
    () => (daemon === undefined ? undefined : `${daemon}\u0000${docKey ?? textKey(text)}`),
    [daemon, docKey, text],
  );
  const box = useHeldHeight(memoryKey, heights);
  return (
    <div className="flow-root min-w-0 max-w-full" ref={box}>
      <ReferenceSurfaceProvider surface={surface}>
        <ProseView
          className={`fy-work-prose min-w-0 max-w-full break-words ${className ?? ''}`.trim()}
          {...(terms === undefined ? {} : { terms })}
          text={text}
        />
      </ReferenceSurfaceProvider>
    </div>
  );
}

/**
 * Holds the box at the height this document was last drawn at while any prose inside it is pending, and remembers the height it is
 * drawn at once nothing is. It acts on the element itself (never through React state), before the first paint of a mount and in
 * the microtask after any change inside it, so no frame ever shows the stand-in at the wrong height. The box is released the moment
 * nothing is pending: a rewritten document is never held to an older height.
 */
function useHeldHeight(memoryKey: string | undefined, heights: RenderedHeights) {
  const box = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || memoryKey === undefined) return undefined;
    const settle = (): void => {
      if (element.querySelector(`[${PENDING_PROSE_ATTRIBUTE}]`) !== null) {
        const held = heights.get(memoryKey);
        element.style.minHeight = held === undefined ? '' : `${String(held)}px`;
        return;
      }
      element.style.minHeight = '';
      heights.remember(memoryKey, element.getBoundingClientRect().height);
    };
    settle();
    const changes = new MutationObserver(settle);
    changes.observe(element, {
      attributes: true,
      attributeFilter: [PENDING_PROSE_ATTRIBUTE],
      childList: true,
      subtree: true,
    });
    // A drawn document grows and shrinks with its screen (a wider window, a font arriving): the height kept is the latest.
    const resizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(settle);
    resizes?.observe(element);
    return () => {
      changes.disconnect();
      resizes?.disconnect();
      element.style.minHeight = '';
    };
  }, [memoryKey, heights]);
  return box;
}
