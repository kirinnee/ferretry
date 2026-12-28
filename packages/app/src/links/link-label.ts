/**
 * A LINK THAT WAS ONLY AN ADDRESS TAKES ITS THING'S NAME, and no line moves for it. Known when the link is first drawn, the name is simply
 * there. Learned later, it takes the address's place only where nothing can move: nothing follows the link in its paragraph, and the
 * paragraph keeps its height (tried and measured before the page is painted). Else the address stays, until the words are drawn anew.
 */
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';

const isInline = (element: Element): boolean => getComputedStyle(element).display.startsWith('inline');

/** The block the link stands in, when nothing follows the link in it. */
export function blockEndedBy(link: Element): HTMLElement | undefined {
  let at: Element = link;
  for (;;) {
    for (let next = at.nextSibling; next !== null; next = next.nextSibling)
      if ((next.textContent ?? '').trim() !== '') return undefined;
    const up = at.parentElement;
    if (up === null) return undefined;
    if (!isInline(up)) return up;
    at = up;
  }
}

export function useLinkLabel(
  name: (() => ReactNode) | undefined,
  /** The link was ours from its first drawing on. */
  first: boolean,
): { readonly label: ReactNode | undefined; readonly ref: RefObject<HTMLAnchorElement | null> } {
  const ref = useRef<HTMLAnchorElement>(null);
  const [label, setLabel] = useState<ReactNode | undefined>(() => (first ? name?.() : undefined));
  const tried = useRef<{ readonly block: HTMLElement; readonly height: number } | undefined>(undefined);
  const settled = useRef(label !== undefined);
  useLayoutEffect(() => {
    if (settled.current || name === undefined || ref.current === null) return;
    settled.current = true;
    const block = blockEndedBy(ref.current);
    if (block === undefined) return;
    tried.current = { block, height: block.offsetHeight };
    setLabel(name());
  }, [name]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured once, right after the name was tried
  useLayoutEffect(() => {
    const was = tried.current;
    tried.current = undefined;
    if (was !== undefined && was.block.offsetHeight !== was.height) setLabel(undefined);
  }, [label]);
  return { label, ref };
}
