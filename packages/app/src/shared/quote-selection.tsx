/**
 * QUOTE, ON EVERY SURFACE (Kirin, 27 December 2026: "quote in composer should be allowed EVERYWHERE"). Mark words on a surface
 * and one small button stands at them; a press puts them, under the reference of the thing they were marked in (`^A12`, `#T12`,
 * `&F12`), into the message box in front of the reader. With no box in reach the button says "Copy quote" and copies the same text.
 *
 * ONE WAY FOR ALL. A surface says only WHAT it shows (`useQuoteSource` on its own element, or `<QuoteSource>` around a part); the
 * frame mounts the one `<QuoteSelection />` that listens, places the button and delivers. A surface inside a surface (a topic's page in
 * an agenda item) wins for the words marked wholly in it, and marked words that leave every surface offer nothing: a quote never names a
 * thing its words are not from.
 *
 * WHAT A SURFACE SAYS IS KEPT BESIDE THE ELEMENT, NOT ON IT: no attribute is read, so words drawn from somebody else's text can
 * never pretend to be another thing.
 */

import { MessageSquareQuote } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { quoteBoxInFront, type QuoteFrom, quoteSelectionIntoComposer, sourcedQuote } from '../compose/quote.ts';
import { browserClipboardWriter, type ClipboardWriter } from '../ui/copy-button.tsx';
import { coarsePointer } from '../ui/lib/coarse-pointer.ts';
import { hasTopLayer, showInTopLayer } from '../ui/lib/top-layer.ts';
import { pageLines } from '../ui/page-line-store.ts';
import { Button } from '../ui/primitives.tsx';
import { type Box, placeQuoteButton, wordsInView } from './quote-placement.ts';

/** What a surface shows, for a quote from it. */
export interface QuoteSourceOf extends QuoteFrom {
  /** The machine the thing is on: its reference means nothing on another one. */
  readonly daemon: string;
}

const sources = new WeakMap<Element, { readonly current: QuoteSourceOf | undefined }>();

/** Says what the element this ref is put on shows. `undefined` (a thing still being read) offers no quote from it. */
export function useQuoteSource(
  source: QuoteSourceOf | undefined,
): (element: Element | null) => (() => void) | undefined {
  const latest = useRef(source);
  latest.current = source;
  return useCallback((element: Element | null) => {
    if (element === null) return undefined;
    sources.set(element, latest);
    return () => void sources.delete(element);
  }, []);
}

/** The same, for a part whose own element belongs to somebody else: a box that draws nothing and changes no layout. */
export function QuoteSource({ children, ...source }: QuoteSourceOf & { readonly children: ReactNode }) {
  return (
    <div className="contents" data-quote-source="" ref={useQuoteSource(source)}>
      {children}
    </div>
  );
}

const elementOf = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement);

/**
 * The last node that has a marked word in it. A triple click marks a paragraph and ENDS at the start of the next one, which may
 * already be another thing's; an end that covers no words is not where the words are.
 */
const lastMarkedNode = (range: Range): Node => {
  if (range.endOffset > 0 || range.endContainer === range.startContainer) return range.endContainer;
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  walker.currentNode = range.endContainer;
  return walker.previousNode() ?? range.endContainer;
};

/** The innermost surface that holds all the marked words. */
const sourceOf = (range: Range): QuoteSourceOf | undefined => {
  const last = lastMarkedNode(range);
  for (let element = elementOf(range.startContainer); element !== null; element = element.parentElement) {
    const source = sources.get(element)?.current;
    if (source !== undefined && element.contains(last)) return source;
  }
  return undefined;
};

/** Where marked words belong to a person who is typing: they are not a surface's words. */
const TYPED_IN = 'input, textarea, [contenteditable]:not([contenteditable="false"])';

interface Marked {
  readonly text: string;
  readonly source: QuoteSourceOf;
  readonly range: Range;
  /** What scrolls the words, so the button goes away with them. */
  readonly scroller: Element | null;
}

const scrollerOf = (range: Range): Element | null => {
  for (let element = elementOf(range.commonAncestorContainer); element !== null; element = element.parentElement) {
    if (element.scrollHeight <= element.clientHeight) continue;
    if (/auto|scroll/u.test(getComputedStyle(element).overflowY)) return element;
  }
  return null;
};

const readMarked = (): Marked | undefined => {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return undefined;
  const range = selection.getRangeAt(0);
  if (elementOf(range.startContainer)?.closest(TYPED_IN) != null) return undefined;
  const source = sourceOf(range);
  if (source === undefined) return undefined;
  const text = selection.toString();
  if (sourcedQuote(text) === '') return undefined;
  return { text, source, range: range.cloneRange(), scroller: scrollerOf(range) };
};

const viewNow = (): Box => {
  const seen = window.visualViewport;
  if (seen == null) return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  return {
    left: seen.offsetLeft,
    top: seen.offsetTop,
    right: seen.offsetLeft + seen.width,
    bottom: seen.offsetTop + seen.height,
  };
};

/** Whether the reader can see that the words arrived: the box has the focus and nothing lies over it. */
const boxIsSeen = (): boolean => {
  const box = document.activeElement;
  if (box === null || !box.matches(TYPED_IN)) return false;
  const { left, top, width, height } = box.getBoundingClientRect();
  if (width === 0 || height === 0) return false;
  const over = document.elementFromPoint(left + width / 2, top + height / 2);
  return over !== null && (box.contains(over) || over.contains(box));
};

/** The one Quote button of the app. The frame mounts it once. */
export function QuoteSelection({ write = browserClipboardWriter() }: { readonly write?: ClipboardWriter }) {
  const [marked, setMarked] = useState<Marked | undefined>(undefined);
  const layer = useRef<HTMLDivElement>(null);
  /** A press on the button is on its way: a phone clears the marked words at the touch, before the click arrives. */
  const pressing = useRef(false);

  useEffect(() => {
    let dragging = false;
    let waiting: number | undefined;
    const read = (): void => {
      waiting = undefined;
      if (pressing.current) return;
      const next = dragging ? undefined : readMarked();
      setMarked(before => (before === undefined && next === undefined ? before : next));
    };
    const soon = (): void => {
      waiting ??= requestAnimationFrame(read);
    };
    const onDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && layer.current?.contains(event.target) === true) return;
      // A press that slid off the button ends here, and what is marked by now is read again.
      if (pressing.current) soon();
      pressing.current = false;
      // With a mouse the button waits for the end of the drag: it would stand in the way of the words still to be marked.
      dragging = event.pointerType === 'mouse' && event.button === 0;
    };
    const onUp = (): void => {
      if (!dragging) return;
      dragging = false;
      soon();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMarked(undefined);
    };
    document.addEventListener('selectionchange', soon);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      if (waiting !== undefined) cancelAnimationFrame(waiting);
      document.removeEventListener('selectionchange', soon);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, []);

  // Listened to only while words are marked: a page that scrolls with nothing marked pays nothing.
  useLayoutEffect(() => {
    if (marked === undefined) return undefined;
    const node = layer.current;
    showInTopLayer(node);
    let waiting: number | undefined;
    const place = (): void => {
      waiting = undefined;
      if (node === null) return;
      const lines = marked.range.getClientRects();
      const first = lines[0];
      const last = lines[lines.length - 1];
      const area = marked.scroller?.getBoundingClientRect() ?? viewNow();
      const seen = first !== undefined && last !== undefined && wordsInView(first, last, area);
      node.style.visibility = seen ? 'visible' : 'hidden';
      if (!seen) return;
      const size = node.getBoundingClientRect();
      const at = placeQuoteButton({ first, last, size, view: viewNow(), touch: coarsePointer() });
      node.style.left = `${String(at.left)}px`;
      node.style.top = `${String(at.top)}px`;
    };
    const soon = (): void => {
      waiting ??= requestAnimationFrame(place);
    };
    place();
    const seen = window.visualViewport;
    document.addEventListener('scroll', soon, { capture: true, passive: true });
    window.addEventListener('resize', soon);
    seen?.addEventListener('resize', soon);
    seen?.addEventListener('scroll', soon);
    return () => {
      if (waiting !== undefined) cancelAnimationFrame(waiting);
      document.removeEventListener('scroll', soon, { capture: true });
      window.removeEventListener('resize', soon);
      seen?.removeEventListener('resize', soon);
      seen?.removeEventListener('scroll', soon);
    };
  }, [marked]);

  if (marked === undefined) return null;
  const { source, text } = marked;
  const box = quoteBoxInFront(source.daemon);

  const press = (): void => {
    pressing.current = false;
    const about = { daemon: source.daemon, act: 'quote' };
    window.getSelection()?.removeAllRanges();
    setMarked(undefined);
    // Looked up again at the press: the box may have gone, or come, since the button was drawn.
    const now = quoteBoxInFront(source.daemon);
    if (now !== null) {
      quoteSelectionIntoComposer(text, now, source);
      requestAnimationFrame(() => {
        if (boxIsSeen()) pageLines.drop(about);
        else
          pageLines.say(
            { ...about, ferret: now.ferretId },
            { kind: 'answer', says: ': the quote is in the message box.' },
          );
      });
      return;
    }
    void write(sourcedQuote(text, source)).then(
      () => pageLines.say(about, { kind: 'answer', says: 'Quote copied. Paste it into a message.' }),
      () => pageLines.say(about, { kind: 'refused', says: 'The browser did not allow the copy.' }),
    );
  };

  return createPortal(
    <div
      className="fixed z-[var(--z-popover)] m-0 border-0 bg-transparent p-0 font-ui [inset:auto]"
      data-quote-button={box === null ? 'copy' : 'box'}
      ref={layer}
      {...(hasTopLayer() ? { popover: 'manual' as const } : {})}
    >
      <Button
        className="select-none shadow-popover"
        icon={<MessageSquareQuote aria-hidden="true" size={14} />}
        onClick={press}
        // The press must not take the marks away from the words it is about.
        onMouseDown={event => event.preventDefault()}
        onPointerCancel={() => {
          pressing.current = false;
        }}
        onPointerDown={() => {
          pressing.current = true;
        }}
        size="sm"
        type="button"
      >
        {box === null ? 'Copy quote' : 'Quote'}
      </Button>
    </div>,
    document.body,
  );
}
