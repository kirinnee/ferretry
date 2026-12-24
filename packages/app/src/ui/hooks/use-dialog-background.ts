import { type RefObject, useLayoutEffect } from 'react';

// Opening order is the interaction stack, including portals inserted in the same React commit.
// Retain sibling claims so controls portalled by a lower dialog are restored when the top closes.
const hosts: HTMLElement[] = [];
const claims = new Map<Element, { readonly inert: boolean; readonly owners: Set<HTMLElement> }>();
let restoreScroll: (() => void) | undefined;

const applyInertStack = (): void => {
  const top = hosts.at(-1);
  for (const [sibling, claim] of claims) {
    sibling.toggleAttribute(
      'inert',
      hosts.includes(sibling as HTMLElement) ? sibling !== top : claim.owners.size > 0 || claim.inert,
    );
  }
  // An earlier effect may already have claimed this host as a page sibling. Explicitly release
  // it BEFORE its focus effect runs; otherwise simultaneous dialogs inert one another.
  top?.removeAttribute('inert');
};

/** Inert page siblings and lock page scrolling until the last Dialog closes. */
export function useDialogBackground(open: boolean, host: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = host.current;
    if (!open || element === null) return;
    if (hosts.length === 0) {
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
    hosts.push(element);
    for (const sibling of document.body.children) {
      // The page's own lines (`page-lines.tsx`) are drawn over a dialog: still read out, and still to be dismissed.
      if (sibling === element || sibling.hasAttribute('data-page-lines')) continue;
      const claim = claims.get(sibling) ?? { inert: sibling.hasAttribute('inert'), owners: new Set<HTMLElement>() };
      claim.owners.add(element);
      claims.set(sibling, claim);
    }
    applyInertStack();
    return () => {
      hosts.splice(hosts.indexOf(element), 1);
      for (const [sibling, claim] of claims) {
        claim.owners.delete(element);
        // Release a closing/detached form immediately, rather than retaining its fields until
        // the outer dialog eventually closes. Other siblings stay inert while anyone holds them.
        if (claim.owners.size > 0 && sibling !== element && sibling.isConnected) continue;
        sibling.toggleAttribute('inert', claim.inert);
        claims.delete(sibling);
      }
      applyInertStack();
      if (hosts.length === 0) {
        restoreScroll?.();
        restoreScroll = undefined;
      }
    };
  }, [open, host]);
}
