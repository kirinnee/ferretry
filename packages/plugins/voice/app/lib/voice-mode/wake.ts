import { useEffect, useSyncExternalStore } from 'react';

/**
 * WHAT KEEPS VOICE MODE USABLE with the phone in a pocket or on a desk (V-7): the Screen Wake Lock, held while voice mode is on
 * (asked for again when the page comes back, released on End; a browser without one, or one that refuses, simply gets nothing),
 * and whether the page is showing. The pure part takes its browser objects as arguments, so a suite drives it without a browser.
 */

interface WakeSentinelLike {
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

/** The part of `navigator` the wake lock needs. */
export interface WakeNavigator {
  readonly wakeLock?: { request(type: 'screen'): Promise<WakeSentinelLike> };
}

/** The part of `document` the wake lock needs. */
export interface WakeDocument {
  readonly visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

const ignore = (): void => undefined;

/**
 * Holds the screen awake until the returned call is made. The browser lets go of a lock whenever the page is hidden, so it is
 * asked for again when the page is visible; a lock still being granted when this stops is let go the moment it arrives.
 */
export function holdScreenAwake(nav: WakeNavigator, doc: WakeDocument): () => void {
  let wanted = true;
  let held: WakeSentinelLike | null = null;
  let asking = false;

  const acquire = async (): Promise<void> => {
    const lock = nav.wakeLock;
    if (!wanted || lock === undefined || held !== null || asking || doc.visibilityState === 'hidden') return;
    asking = true;
    try {
      const got = await lock.request('screen');
      if (!wanted) {
        void got.release().catch(ignore);
        return;
      }
      held = got;
      got.addEventListener('release', () => {
        if (held === got) held = null;
      });
    } catch {
      // Refused (a low battery, a policy): voice mode works the same, the screen just may sleep.
    } finally {
      asking = false;
    }
  };

  const onVisibility = (): void => {
    if (doc.visibilityState === 'visible') void acquire();
  };
  doc.addEventListener('visibilitychange', onVisibility);
  void acquire();

  return () => {
    wanted = false;
    doc.removeEventListener('visibilitychange', onVisibility);
    const sentinel = held;
    held = null;
    if (sentinel !== null) void sentinel.release().catch(ignore);
  };
}

// --- Hooks ------------------------------------------------------------------------------------------------------------------

/** Holds the screen awake while the calling component is mounted (voice mode is on). Nothing where there is no wake lock. */
export function useScreenAwake(): void {
  useEffect(() => {
    if (typeof navigator === 'undefined' || typeof document === 'undefined') return undefined;
    return holdScreenAwake(navigator as unknown as WakeNavigator, document);
  }, []);
}

const watchVisibility = (listener: () => void): (() => void) => {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
};

/** Whether the page is showing (not hidden behind another app or a locked screen), following the browser's own changes. */
export function usePageVisible(): boolean {
  return useSyncExternalStore(
    watchVisibility,
    () => document.visibilityState !== 'hidden',
    () => true,
  );
}
