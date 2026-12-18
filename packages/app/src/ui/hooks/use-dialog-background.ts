import { type RefObject, useLayoutEffect } from 'react';

// Each dialog owns the siblings it covered on opening. Reference-count those claims so a lower
// dialog cannot release the page under an upper one, while closing the upper one still restores
// any portalled control the lower dialog opened (SelectBox's desktop popover, for example).
const hosts = new Set<HTMLElement>();
const claims = new Map<Element, { readonly inert: boolean; readonly owners: Set<HTMLElement> }>();
let restoreScroll: (() => void) | undefined;

/** Inert page siblings and lock page scrolling until the last Dialog closes. */
export function useDialogBackground(open: boolean, host: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = host.current;
    if (!open || element === null) return;
    if (hosts.size === 0) {
      const styles = [document.documentElement.style, document.body.style];
      const previous = styles.map(style => [style.getPropertyValue('overflow'), style.getPropertyPriority('overflow')]);
      for (const style of styles) style.setProperty('overflow', 'hidden');
      restoreScroll = () => {
        for (const [index, style] of styles.entries()) {
          const [value = '', priority = ''] = previous[index] ?? [];
          if (value === '') style.removeProperty('overflow');
          else style.setProperty('overflow', value, priority);
        }
      };
    }
    hosts.add(element);
    for (const sibling of document.body.children) {
      if (sibling === element) continue;
      const claim = claims.get(sibling) ?? { inert: sibling.hasAttribute('inert'), owners: new Set<HTMLElement>() };
      claim.owners.add(element);
      claims.set(sibling, claim);
      sibling.setAttribute('inert', '');
    }
    return () => {
      hosts.delete(element);
      for (const [sibling, claim] of claims) {
        claim.owners.delete(element);
        // Release a closing/detached form immediately, rather than retaining its fields until
        // the outer dialog eventually closes. Other siblings stay inert while anyone holds them.
        if (claim.owners.size > 0 && sibling !== element && sibling.isConnected) continue;
        sibling.toggleAttribute('inert', claim.inert);
        claims.delete(sibling);
      }
      if (hosts.size === 0) {
        restoreScroll?.();
        restoreScroll = undefined;
      }
    };
  }, [open, host]);
}
