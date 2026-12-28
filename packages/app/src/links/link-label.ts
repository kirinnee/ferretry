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

/**
 * The name to draw in place of the link's words, and the ref its anchor needs. Whether the words are only the address is read off the drawn
 * link, not off what was handed over: a renderer may hand over elements. An address that grows while its message is still written is another
 * link each time, so it never keeps the name of the one before.
 */
export function useLinkLabel(
  name: (() => ReactNode) | undefined,
  href: string | undefined,
  /** The link was ours from its first drawing on. */
  first: boolean,
): { readonly label: ReactNode | undefined; readonly ref: RefObject<HTMLAnchorElement | null> } {
  const ref = useRef<HTMLAnchorElement>(null);
  const [kept, setKept] = useState<{ readonly href: string; readonly label: ReactNode } | undefined>(undefined);
  const tried = useRef<{ readonly block: HTMLElement; readonly height: number } | undefined>(undefined);
  /** The address drawn last, and the one that is settled: named, or left as it is. */
  const drawn = useRef<string | undefined>(undefined);
  const settled = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const link = ref.current;
    if (link === null || href === undefined) return;
    // Before anybody has seen this address drawn, nothing can move under their eyes.
    const unseen = drawn.current !== href && (first || drawn.current !== undefined);
    drawn.current = href;
    if (settled.current === href || name === undefined) return;
    settled.current = href;
    if (link.textContent !== href) return;
    if (!unseen) {
      const block = blockEndedBy(link);
      if (block === undefined) return;
      tried.current = { block, height: block.offsetHeight };
    }
    setKept({ href, label: name() });
  }, [name, href, first]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured once, right after the name was tried
  useLayoutEffect(() => {
    const was = tried.current;
    tried.current = undefined;
    if (was !== undefined && was.block.offsetHeight !== was.height) setKept(undefined);
  }, [kept]);
  return { label: kept?.href === href ? kept?.label : undefined, ref };
}
