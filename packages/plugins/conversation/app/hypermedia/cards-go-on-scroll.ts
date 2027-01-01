import { useEffect } from 'react';

/**
 * A SMALL CARD OF A PART GOES WHEN THE TEXT UNDER IT SCROLLS, as a tip does everywhere: it would travel with its mark over the bars of the page (the numbers of a
 * chart stood over an item's title). It is out of sight at once (`CARD_GOING_ATTRIBUTE`, `dh-theme.css`), and Durian is told what closes a card: the pointer left
 * it. One standing still beside a bar stays, whole. A phone's card that has a place of its own in the text lies over nothing, and stays; so does a card whose own
 * words are scrolled.
 */
export const CARD_GOING_ATTRIBUTE = 'data-fy-card-going';

/** Durian waits 160 ms before the card of a pointer that left goes, and anew each time it is told: so it is told once in this time. */
const CLOSING_MS = 200;
/** So long after the last scroll a card that is open is one somebody looks at. */
const STILL_MS = 250;
const told = new WeakMap<Element, number>();
const shown = new WeakMap<Element, number>();

const onScroll = (event: Event): void => {
  // A live list the browser keeps, so a scroll with no card open costs nothing.
  for (const card of document.getElementsByClassName('dh-pop')) {
    if (card.classList.contains('dh-pop-slotted') || card.closest('.dh-doc') === null) continue;
    if (!(event.target instanceof Node) || !event.target.contains(card) || event.target === card) continue;
    card.setAttribute(CARD_GOING_ATTRIBUTE, '');
    window.clearTimeout(shown.get(card));
    shown.set(
      card,
      window.setTimeout(() => card.removeAttribute(CARD_GOING_ATTRIBUTE), STILL_MS),
    );
    if (event.timeStamp - (told.get(card) ?? Number.NEGATIVE_INFINITY) < CLOSING_MS) continue;
    told.set(card, event.timeStamp);
    card.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }));
  }
};

let texts = 0;
/** One listener for the page, however many texts are drawn on it. */
export const useCardsGoOnScroll = (): void => {
  useEffect(() => {
    texts += 1;
    if (texts === 1) document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      texts -= 1;
      if (texts === 0) document.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, []);
};
