/**
 * WHAT STANDS AT MARKED WORDS: the app's Quote button, and a surface's own few buttons for them (a pull request's). Placed by
 * `quote-placement.ts`: on the screen, never on the words, and on a phone never where the system draws its own menu. It is drawn over
 * everything (the browser's top layer) and hides while its words are scrolled out of sight.
 */

import { type ReactNode, type RefObject, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { coarsePointer } from '../ui/lib/coarse-pointer.ts';
import { hasTopLayer, showInTopLayer } from '../ui/lib/top-layer.ts';
import { type Box, placeQuoteButton, wordsInView } from './quote-placement.ts';

const elementOf = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement);

/** Where marked words stand: a `Range` of the page, or what a surface that draws its own words says of them. No lines: out of sight. */
export interface MarkedPlace {
  getClientRects(): ArrayLike<Box>;
  readonly commonAncestorContainer: Node;
}

/** What scrolls the words, so that what stands at them goes away with them. */
const scrollerOf = (range: MarkedPlace): Element | null => {
  for (let element = elementOf(range.commonAncestorContainer); element !== null; element = element.parentElement) {
    if (element.scrollHeight <= element.clientHeight) continue;
    if (/auto|scroll/u.test(getComputedStyle(element).overflowY)) return element;
  }
  return null;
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

export function AtMarkedWords({
  range,
  layer,
  children,
}: {
  /** The marked words; a new range is a new place. */
  readonly range: MarkedPlace;
  /** Filled with the element the children stand in. */
  readonly layer?: RefObject<HTMLDivElement | null>;
  readonly children: ReactNode;
}) {
  const own = useRef<HTMLDivElement>(null);
  const held = layer ?? own;
  // Listened to only while words are marked: a page that scrolls with nothing marked pays nothing.
  useLayoutEffect(() => {
    const node = held.current;
    const scroller = scrollerOf(range);
    showInTopLayer(node);
    let waiting: number | undefined;
    const place = (): void => {
      waiting = undefined;
      if (node === null) return;
      const lines = range.getClientRects();
      const first = lines[0];
      const last = lines[lines.length - 1];
      const area = scroller?.getBoundingClientRect() ?? viewNow();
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
  }, [range, held]);
  return createPortal(
    <div
      className="fixed z-[var(--z-popover)] m-0 border-0 bg-transparent p-0 font-ui [inset:auto]"
      data-at-marked-words=""
      ref={held}
      {...(hasTopLayer() ? { popover: 'manual' as const } : {})}
    >
      {children}
    </div>,
    document.body,
  );
}
