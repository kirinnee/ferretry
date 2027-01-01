import { useLinkBehaviour } from '@ferretry/app/ui';
import { type MouseEvent, useCallback } from 'react';

/**
 * THE LINKS DURIAN DRAWS ITSELF. A link in prose goes through our own slot (`slots.tsx`), but the references list, the meanings of words, the card
 * of either and the Download of a file draw plain anchors. One listener on the message's box gives those the same two rules: an address opens where
 * every outside link opens ("Open links in"), never over the app, and an `#anchor` scrolls inside the message without touching the address bar.
 * (The URL policy has already decided which of them are links at all.)
 *
 * A Download of an address is one of them: a browser does not save another host's file, it opens it where the link stands, which would be in place of
 * the app. Only a file the page made itself (a `blob:`) is left to the browser, to be saved.
 */

const PART_LINK = ':is(.refs, .glossary, .dh-pop) a[href], a[download][href]:not([href^="blob:"], [href^="data:"])';

/** The id an `#anchor` names; one with a broken `%` escape is taken as it stands, and names nothing. */
function decoded(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

/** Scrolls to the element of the same document an `#anchor` names; does nothing for a click that asks for a new tab. */
export function jumpToAnchor(event: MouseEvent<HTMLElement>, anchor: Element, block: 'start' | 'center'): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return;
  const target = anchor.ownerDocument.getElementById(decoded((anchor.getAttribute('href') ?? '').slice(1)));
  if (target === null) return;
  event.preventDefault();
  target.scrollIntoView({ block });
}

/**
 * The click listener for a message's box (React hands it the clicks in a card drawn elsewhere, too). `own` names the anchors it answers for: the
 * rendered diff (`md-diff.tsx`) has more kinds of them.
 */
export function usePartLinks(own: string = PART_LINK): (event: MouseEvent<HTMLElement>) => void {
  const links = useLinkBehaviour();
  return useCallback(
    event => {
      const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>(own) : null;
      if (anchor === null) return;
      const href = anchor.getAttribute('href') ?? '';
      if (href.startsWith('#')) {
        jumpToAnchor(event, anchor, 'center');
        return;
      }
      // The browser follows the anchor after this listener, so where nothing takes the tap it opens beside the app.
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      links.activate(event, { href, element: anchor });
    },
    [links, own],
  );
}
