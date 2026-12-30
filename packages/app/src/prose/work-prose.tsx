import { createContext, type KeyboardEvent, type RefObject, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import {
  type ReferenceSurface,
  ReferenceSurfaceProvider,
  useReferenceSurface,
} from '../references/reference-surface.tsx';
import { useViewPlace } from '../shell/view-place.tsx';
import { PENDING_PROSE_ATTRIBUTE } from './pending-prose.ts';
import { type ProseProps, type ProseTerm, ProseView } from './prose-view.tsx';
import { useShownWords } from './shown-words.tsx';
import { deviceHeights, heightKey, type RenderedHeights, textKey } from './rendered-height.ts';

/**
 * THE ONE PROSE RENDERER FOR WORK TEXT: an agenda item's body and tabs, a topic page's tabs, a task's brief, spec,
 * clarifications and progress. It is the shell's `ProseView`, so it is drawn by Conversation's Durian hypermedia — the
 * same grammar, the same proof before a link, the same click behaviour as the chat — and by the shell's Markdown while
 * that chunk loads or where it may not draw. There is no second grammar: a surface that shows Work text imports this
 * and nothing else.
 *
 * THE CHAT'S DOOR IS NEVER LENT, WHEREVER IT SITS (docs/fy-render.md): the door belongs to the chat's own surface, and a React
 * context reaches every descendant, a portal included, so a Work text drawn inside the ferret-side drawer would otherwise
 * inherit the chat's. This view therefore sets its OWN surface: what the reader above proved and may open, with the fence
 * capability removed. A page that asks (`illustrations`) is lent a NARROWER door by Conversation's view
 * (`render/page-fences.ts`): a diagram, a chart, an inline picture; no `src:` picture, map, script or task pointer; a FILE (`'diagrams'`) a diagram and a chart alone. A page
 * that does not ask keeps every such fence as code, never a hole.
 *
 * THE BOX HOLDS ITS HEIGHT WHILE THE TEXT IS READ. The text is read in the Durian worker, as the chat's is (no parser on the
 * page), so a document arrives after the first paint and the plain text drawn meanwhile is another height. The box remembers per
 * device how tall the document was last drawn AT ITS WIDTH (`rendered-height.ts`; by its `docKey`, else by its words, and by the width of
 * the area that holds it (`roomOf`): the same words are another height on another width, so a phone turned on its side is a FIRST VIEW at
 * the new width, never held at the old one) and, for as long as the text is pending, IS that tall (`height: H; overflow: hidden`, never a minimum: a plain text taller than the document can never
 * push the page), so a REVISIT at the same width shifts nothing. It is released to its own height the moment the document draws. A
 * document never drawn on this device at this width has no height to hold: its first view on a cold worker may settle once.
 *
 * WHAT HOLDS THE BOX IS ITS OWN TEXT. Only a pending prose whose nearest Work text box is this one counts: a glossary tip is drawn into
 * the box by a Work text of its own (its own box, its own height), and while that definition is read the OUTER box is not held, because
 * a held box clips, and the tip hangs below the last line.
 *
 * THE BOX IS WHERE FOCUS GOES WHEN ITS TEXT IS REWRITTEN (`tabIndex={-1}`, offered to a term through `useProseFocusTarget`): a reader
 * who was on a word or a tip that a rewrite removed is put on this box, never on the page body and never on another term.
 *
 * The box is a block formatting context (`flow-root`): the document's own outer margin stays inside it, so the height it is held at,
 * measured with that margin, is the height the page keeps (a margin that collapsed out of a held box would move what follows).
 *
 * The wrapper only fixes the box: it may shrink inside a flex row and breaks a long word, so a phone never scrolls the
 * page sideways.
 */
/** What marks a Work text's box, so a pending prose is known to belong to the nearest one. */
const WORK_PROSE_ATTRIBUTE = 'data-fy-work-prose';
const FocusTargetContext = createContext<RefObject<HTMLElement | null> | null>(null);

/** The prose box a reader is put on when the word or tip they were on is gone (a stable ref), or `null` outside a Work text. */
export const useProseFocusTarget = (): RefObject<HTMLElement | null> | null => useContext(FocusTargetContext);

/**
 * A WORD OF THE TEXT THAT IS OPEN (Durian's meaning), in its own box. Durian closes its meaning on Escape from a listener on `document` and says
 * nothing about it, and a dialog that holds this text (the item in the side panel) hears the same key and closes itself too: one Escape would
 * end both. A dialog leaves an Escape that something inside it has already used (`defaultPrevented`), so the box says it was used while one of
 * its words is open — here, in React's own pass, which runs before any listener on `document`, and which a key typed inside the meaning
 * reaches as well (a portal bubbles through its owner). Nothing is stopped: Durian still hears the key and closes the meaning. The second
 * Escape finds no open word and goes to the dialog as ever. The dialog hook itself is every dialog's and is not touched.
 */
const OPEN_WORD = "[data-dh-slot='term'][aria-expanded='true']";
const usedByOpenWord = (event: KeyboardEvent<HTMLElement>): void => {
  if (event.key === 'Escape' && event.currentTarget.querySelector(OPEN_WORD) !== null) event.preventDefault();
};

export function WorkProse({
  text,
  className,
  terms,
  docKey,
  fileKey,
  illustrations,
  mergeCards,
  heights = deviceHeights,
  postProcessing,
}: {
  readonly text: string;
  readonly className?: string;
  /** The task's glossary: each use of a term in this text is a term the reader can ask about (Conversation's view draws it). */
  readonly terms?: readonly ProseTerm[];
  /** Names this document within its machine (`agenda:A12:why`, `task:F12:brief`), so a rewrite of it keeps the box's height. Absent: the words themselves name it. */
  readonly docKey?: string;
  /** The text is a FILE's (see `ProseProps.fileKey`): read without the chat's pre-parse limits, and its last drawing kept while a rewrite of the same key is read. */
  readonly fileKey?: string;
  /** The page may draw diagrams, charts and inline pictures through Conversation's narrower page door (`ProseProps.illustrations`). Absent: such a block stays code. */
  readonly illustrations?: ProseProps['illustrations'];
  /** A ferret's own words, which may hold a merge card (`ProseProps.mergeCards`). Absent: none. */
  readonly mergeCards?: boolean;
  /** Where this device remembers heights. Absent: the browser's own storage. */
  readonly heights?: RenderedHeights;
  /** Plugins that asked to post-process this kind of text may change how it is drawn (never what is stored or copied). Absent: none. */
  readonly postProcessing?: ProseProps['postProcessing'];
}) {
  const asks = illustrations !== undefined && illustrations !== false;
  // THE WORDS OF WHAT THE PAGE SHOWS (`shown-words.tsx`), never for a text of strangers or a file: those may bring any words, and a meaning
  // is the page's own voice. The page's own terms stand first.
  const explained = useShownWords(terms);
  const words = fileKey !== undefined || illustrations === 'diagrams' ? terms : explained;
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
  const box = useRef<HTMLDivElement | null>(null);
  useHeldHeight(box, memoryKey, heights);
  useKeptFocus(box);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it reads a key that bubbles through it and takes no action of its own (see usedByOpenWord)
    <div
      className="flow-root min-w-0 max-w-full"
      {...{ [WORK_PROSE_ATTRIBUTE]: '' }}
      {...(asks ? { 'data-work-illustrations': illustrations === true ? '' : illustrations } : {})}
      onKeyDown={usedByOpenWord}
      ref={box}
      tabIndex={-1}
    >
      <FocusTargetContext.Provider value={box}>
        <ReferenceSurfaceProvider surface={surface}>
          <ProseView
            className={`fy-work-prose min-w-0 max-w-full break-words ${className ?? ''}`.trim()}
            {...(words === undefined ? {} : { terms: words })}
            {...(postProcessing === undefined ? {} : { postProcessing })}
            {...(fileKey === undefined ? {} : { fileKey })}
            {...(asks ? { illustrations } : {})}
            {...(mergeCards === true ? { mergeCards } : {})}
            text={text}
          />
        </ReferenceSurfaceProvider>
      </FocusTargetContext.Provider>
    </div>
  );
}

/**
 * The width the box is drawn in: the width of the screen area that holds it (the nearest ancestor that scrolls or clips, else the window),
 * never the box's own or its parent's. A box inside a table cell or a flex row is as wide as its CONTENT makes it, and the stand-in and the
 * document are not the same words, so such a width would differ between the two and a revisit would look for a height under a width it
 * was never remembered at. The area is as wide with the stand-in as with the document, whatever either wraps to, and it is the border box
 * (a scrollbar appearing when the document draws does not change it).
 */
const roomOf = (element: HTMLElement): number => {
  for (let up = element.parentElement; up !== null; up = up.parentElement) {
    const { overflowY, overflowX } = getComputedStyle(up);
    if (
      [overflowY, overflowX].some(
        value => value === 'auto' || value === 'scroll' || value === 'hidden' || value === 'clip',
      )
    )
      return up.getBoundingClientRect().width;
  }
  return window.innerWidth;
};

/**
 * Keeps the reader's place when the word or tip they were on is removed by a rewrite. React drops a removed node's focus to the page
 * body without a word to anyone, and the component that owned it is already gone, so the box itself keeps watch: it notes the element
 * focus is on, and after any change inside it (once the commit is done) puts focus on the box if that element was removed and focus
 * is on the body. Focus anywhere else is never taken.
 */
function useKeptFocus(box: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return undefined;
    let owner: Element | null = null;
    const entered = (event: FocusEvent): void => {
      owner = event.target instanceof Element ? event.target : null;
    };
    const left = (event: FocusEvent): void => {
      if (event.relatedTarget !== null) {
        owner = null;
        return;
      }
      // Focus went nowhere: a removed node (kept, for the change that follows) or a blur (still on the page: forgotten).
      queueMicrotask(() => {
        if (owner?.isConnected) owner = null;
      });
    };
    element.addEventListener('focusin', entered);
    element.addEventListener('focusout', left);
    const changes = new MutationObserver(() => {
      if (owner === null || owner.isConnected) return;
      owner = null;
      const active = document.activeElement;
      if (active === null || active === document.body) element.focus({ preventScroll: true });
    });
    changes.observe(element, { childList: true, subtree: true });
    return () => {
      element.removeEventListener('focusin', entered);
      element.removeEventListener('focusout', left);
      changes.disconnect();
    };
  }, [box]);
}

/**
 * Sets the box to the height this document was last drawn at (`height`, `overflow: hidden`) while any prose inside it is pending, and remembers the height it is
 * drawn at once nothing is. It acts on the element itself (never through React state), before the first paint of a mount and in
 * the microtask after any change inside it, so no frame ever shows the stand-in at the wrong height. The box is released the moment
 * nothing is pending: a rewritten document is never held to an older height.
 */
function useHeldHeight(box: RefObject<HTMLDivElement | null>, memoryKey: string | undefined, heights: RenderedHeights) {
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || memoryKey === undefined) return undefined;
    const release = (): void => {
      element.style.height = '';
      element.style.overflow = '';
    };
    const ownsPending = (): boolean =>
      [...element.querySelectorAll(`[${PENDING_PROSE_ATTRIBUTE}]`)].some(
        pending => pending.closest(`[${WORK_PROSE_ATTRIBUTE}]`) === element,
      );
    const settle = (): void => {
      const at = heightKey(memoryKey, roomOf(element));
      if (ownsPending()) {
        const held = heights.get(at);
        if (held === undefined) release();
        else {
          element.style.height = `${String(held)}px`;
          element.style.overflow = 'hidden';
        }
        return;
      }
      release();
      heights.remember(at, element.getBoundingClientRect().height);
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
      release();
    };
  }, [box, memoryKey, heights]);
}
