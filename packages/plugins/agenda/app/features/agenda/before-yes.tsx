/** THE NOTE BEFORE A YES: what to look at first stands over a spec and scrolls away, while Approve stays in sight. Then one line over the buttons leads back to it. */
import { type ReactNode, type RefObject, useCallback } from 'react';

/** How Board begins the paragraph, for a spec and for a design (`noteBeforeYes` in `plan-item.ts`). Only a paragraph that STARTS so is the note: a ferret's own words stand behind a list mark. */
const NOTE = '**Before you say yes:**';

/** The note whole: when it ends in ":" the list under it, a paragraph of its own, belongs to it (the decisions nobody made yet). */
export const noteOf = (where: string | undefined): string | undefined => {
  const parts = where?.split('\n\n') ?? [];
  const at = parts.findIndex(part => part.startsWith(NOTE));
  const [note, list] = at < 0 ? [] : parts.slice(at, at + 2);
  return note?.trimEnd().endsWith(':') === true && list?.startsWith('- ') === true ? `${note}\n\n${list}` : note;
};

/** The card with the note in it. `onSight` says whether any of it is in sight; a browser that cannot tell says nothing, and the line stays. */
export function NoteBeforeYes({
  card,
  onSight,
  children,
}: {
  readonly card: RefObject<HTMLDivElement | null>;
  readonly onSight: (seen: boolean) => void;
  readonly children: ReactNode;
}) {
  const watch = useCallback(
    (node: HTMLDivElement | null) => {
      card.current = node;
      if (node === null || typeof IntersectionObserver === 'undefined') return;
      const sheet = node.closest('.fy-ask-sheet');
      const head = sheet?.querySelector<HTMLElement>('.fy-ask-head') ?? null;
      let sight: IntersectionObserver | undefined;
      // The head of the item stays over the words that scroll under it: behind it, as high as it is now, nothing is in sight.
      const look = (): void => {
        sight?.disconnect();
        sight = new IntersectionObserver(seen => onSight(seen.at(-1)?.isIntersecting === true), {
          root: sheet,
          rootMargin: `-${String(head?.offsetHeight ?? 0)}px 0px 0px 0px`,
        });
        sight.observe(node);
      };
      look();
      const grows = head === null || typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(look);
      if (head !== null) grows?.observe(head, { box: 'border-box' });
      return () => {
        grows?.disconnect();
        sight?.disconnect();
        card.current = null;
        onSight(false);
      };
    },
    [card, onSight],
  );
  return (
    <div className="fy-ask-note-card" data-note-before-yes="" ref={watch} tabIndex={-1}>
      {children}
    </div>
  );
}

/** The line over the buttons. While the card is in sight it keeps its room, so nothing moves under a finger, but is neither seen nor reached. */
export function NoteLine({
  card,
  inSight,
}: {
  readonly card: RefObject<HTMLDivElement | null>;
  readonly inSight: boolean;
}) {
  return (
    <button
      className="fy-ask-need__below fy-ask-note-line"
      data-note-line={inSight ? 'in-sight' : ''}
      onClick={() => {
        card.current?.focus({ preventScroll: true });
        // The whole card, or of one taller than the screen its end, where the note stands.
        card.current?.scrollIntoView?.({ block: 'nearest' });
      }}
      type="button"
    >
      Before you say yes: read the note at the top
    </button>
  );
}
