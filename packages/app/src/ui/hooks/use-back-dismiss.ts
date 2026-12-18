import { useEffect, useRef } from 'react';

const MARKER = 'fyBackDismiss';
const layers: string[] = [];

const markerOf = (state: unknown): unknown =>
  typeof state === 'object' && state !== null ? (state as Record<string, unknown>)[MARKER] : undefined;

/**
 * Lets the platform Back (a phone's back gesture, the browser button) dismiss an overlay instead of leaving
 * the page behind it. While `active`, one history entry is pushed at the SAME address, so Back lands on the
 * entry below and the overlay closes; a dismissal made any other way takes that entry back out. If the page
 * navigated away meanwhile, the entry is no longer the current one and is left alone rather than undoing the
 * navigation. `dismissible: false` holds the overlay through repeated Back presses; a caller must
 * answer or explicitly dismiss it. Only the newest overlay handles a Back press.
 */
export function useBackDismiss(
  active: boolean,
  dismiss: () => void,
  { dismissible = true }: { readonly dismissible?: boolean } = {},
): void {
  const dismissRef = useRef(dismiss);
  const dismissibleRef = useRef(dismissible);
  useEffect(() => {
    dismissRef.current = dismiss;
    dismissibleRef.current = dismissible;
  }, [dismiss, dismissible]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let release: (() => void) | undefined;
    // StrictMode replays mount effects. Its first cleanup must not queue a history.back()
    // that arrives after the second setup and looks like the reader dismissing the dialog.
    queueMicrotask(() => {
      if (cancelled) return;
      const token = `${Date.now()}-${Math.random()}`;
      const kept =
        typeof window.history.state === 'object' && window.history.state !== null ? window.history.state : {};
      window.history.pushState({ ...kept, [MARKER]: token }, '');
      layers.push(token);
      let pushed = true;
      const onPop = (): void => {
        if (!pushed || layers.at(-1) !== token || markerOf(window.history.state) === token) return;
        // A required answer consumes Back but stays open. Re-arm the SAME entry so repeated Back
        // cannot leave the app; changing the caller's rule later does not push another entry.
        if (!dismissibleRef.current) {
          window.history.pushState({ ...kept, [MARKER]: token }, '');
          return;
        }
        pushed = false;
        dismissRef.current();
      };
      window.addEventListener('popstate', onPop);
      release = () => {
        window.removeEventListener('popstate', onPop);
        layers.splice(layers.indexOf(token), 1);
        if (pushed && markerOf(window.history.state) === token) window.history.back();
      };
    });
    return () => {
      cancelled = true;
      release?.();
    };
  }, [active]);
}
