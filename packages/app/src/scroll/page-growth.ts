/** The elements a page is laid out in: its region has no box of its own (`display: contents`), nor has every wrapper in it. */
const laidOut = (within: Element): readonly Element[] =>
  [...within.children].flatMap(child => (getComputedStyle(child).display === 'contents' ? laidOut(child) : [child]));

/**
 * `changed` is called after anything in the page is added, taken out, written anew, or has another size (a picture that came, a part that opens).
 * It stands around every page, the chat that streams an answer too, so a change inside what is watched already costs one look at where it was:
 * asking for a style makes the browser work out the whole page's.
 */
export function watchGrowth(region: Element, changed: () => void): () => void {
  const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(changed);
  let watched: readonly Element[] = [];
  const watch = (): void => {
    const now = laidOut(region);
    for (const gone of watched) if (!now.includes(gone)) sizes?.unobserve(gone);
    for (const come of now) if (!watched.includes(come)) sizes?.observe(come);
    watched = now;
  };
  const content = new MutationObserver(changes => {
    const isNew = ({ type, target }: MutationRecord): boolean =>
      type === 'childList' && !watched.some(element => element.contains(target));
    if (changes.some(isNew)) watch();
    changed();
  });
  content.observe(region, { childList: true, subtree: true, characterData: true });
  watch();
  return () => {
    content.disconnect();
    sizes?.disconnect();
  };
}
