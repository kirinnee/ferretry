/** How long a page that is opened is left alone, and the longest wait for a quiet moment after that. */
const REST_MS = 500;
const LONGEST_MS = 1_000;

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
 * THE WORDS COME FIRST. What comes into sight, or comes near because somebody scrolls, is near at once. What stands near from the start, out of sight,
 * is there because a page was just opened: it is near once that page is at rest, so nothing that is done ahead holds up the opening. Where nothing can
 * look, it is near.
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
  let told = false;
  let opened = true;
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
      const stoodThere = opened;
      opened = false;
      if (shows(entries) && stoodThere) takeBack = atRest(() => say(true));
      else say(shows(entries));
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
