import { PAIRING_SCREEN_META_NAME, PAIRING_SCREEN_SEEN_META_NAME } from '@ferretry/std/pairing-screen';
import { useLayoutEffect } from 'react';

/**
 * THE MARKER A SCREEN SHOWING A LIVE WORKER CODE CARRIES (docs/pairing.md, "Never show it to an agent"). The same two `<meta>`
 * elements Access's Add-a-device panel holds, under the same names (`@ferretry/std/pairing-screen` owns them), so the browser the
 * daemon drives refuses this page's text, picture and markup while a code is on it. A layout effect, so no task can see the code
 * without the marker; the removal waits one microtask, so the marker outlives the code's nodes.
 */
export function usePairingScreenMarker(shown: boolean): void {
  useLayoutEffect(() => {
    if (!shown || typeof document === 'undefined') return;
    const seen = document.head.querySelector(`meta[name="${PAIRING_SCREEN_SEEN_META_NAME}"]`);
    if (seen === null) {
      const counter = document.createElement('meta');
      counter.name = PAIRING_SCREEN_SEEN_META_NAME;
      counter.content = '1';
      document.head.appendChild(counter);
    } else seen.setAttribute('content', String((Number(seen.getAttribute('content')) || 0) + 1));
    const meta = document.createElement('meta');
    meta.name = PAIRING_SCREEN_META_NAME;
    meta.content = 'shown';
    document.head.appendChild(meta);
    return () => queueMicrotask(() => meta.remove());
  }, [shown]);
}
