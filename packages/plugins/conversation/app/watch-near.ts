/** How long a page that is opened is left alone, and the longest wait for a quiet moment after that. */
const REST_MS = 500;
const LONGEST_MS = 1_000;

/** What a person moves a page with, and how long after the last of it, or of the scrolling it set going, the page still counts as moved by them. */
const HAND = ['wheel', 'touchmove'] as const;
/** In a box of its own also a key, and a press that drags its scrollbar. On the window the press that OPENS a page would count as one. */
const HAND_IN_A_BOX = [...HAND, 'keydown', 'pointerdown'] as const;
const GOES_ON_MS = 500;
const hands = new WeakMap<EventTarget, () => boolean>();

/**
 * Whether a person moves `box` at this moment (`null`: the window). A page scrolls by itself as well: to its end or to the place it was left at when it
 * opens, and when something in it grows. That is nobody's hand. A finger that has let go is: the scrolling it set going runs on.
 */
function movedByHand(box: Element | null): () => boolean {
  const where: EventTarget = box ?? window;
  const known = hands.get(where);
  if (known !== undefined) return known;
  let at = Number.NEGATIVE_INFINITY;
  const moved = (): boolean => performance.now() - at < GOES_ON_MS;
  const now = (): void => {
    at = performance.now();
  };
  for (const each of box === null ? HAND : HAND_IN_A_BOX)
    where.addEventListener(each, now, { capture: true, passive: true });
  where.addEventListener('scroll', () => moved() && now(), { passive: true });
  hands.set(where, moved);
  return moved;
}

/** Runs `then` in a quiet moment after the page came to rest. Safari has no `requestIdleCallback`: there the rest is all. Answers how to take it back. */
function atRest(then: () => void): () => void {
  let idle: number | undefined;
  const timer = setTimeout(() => {
    if (typeof requestIdleCallback === 'undefined') then();
    else idle = requestIdleCallback(then, { timeout: LONGEST_MS });
  }, REST_MS);
  return () => {
    clearTimeout(timer);
    if (idle !== undefined) cancelIdleCallback(idle);
  };
}

/**
 * SAYS WHEN `element` IS NEAR WHAT IS READ, AND WHEN IT NO LONGER IS: `ahead` around `box`, the box it is scrolled in (`null`: the window).
 *
 * THE WORDS COME FIRST. What comes into sight, or comes near because a person scrolls, is near at once. What comes near out of sight without a hand is
 * there because a page was opened, or scrolled by itself: it is near once the page is at rest, so nothing that is done ahead holds up an opening.
 * Where nothing can look, it is near.
 */
export function watchNear(
  element: Element,
  { box, ahead }: { readonly box: Element | null; readonly ahead: string },
  tell: (near: boolean) => void,
): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    tell(true);
    return () => undefined;
  }
  const shows = (entries: readonly IntersectionObserverEntry[]): boolean => entries.at(-1)?.isIntersecting === true;
  const byHand = movedByHand(box);
  let told = false;
  let takeBack: (() => void) | undefined;
  const say = (near: boolean): void => {
    takeBack?.();
    takeBack = undefined;
    if (near === told) return;
    told = near;
    tell(near);
  };
  const near = new IntersectionObserver(
    entries => {
      if (!shows(entries)) say(false);
      else if (byHand()) say(true);
      else takeBack ??= atRest(() => say(true));
    },
    { root: box, rootMargin: ahead },
  );
  const sight = new IntersectionObserver(entries => shows(entries) && say(true), { root: box });
  near.observe(element);
  sight.observe(element);
  return () => {
    near.disconnect();
    sight.disconnect();
    takeBack?.();
  };
}
