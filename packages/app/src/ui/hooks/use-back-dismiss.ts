import { useEffect, useRef } from 'react';

const MARKER = 'fyBackDismiss';
const layers: string[] = [];

// Structural typing keeps the fallback available on engines without this platform API.
interface PlatformCloseWatcher extends EventTarget {
  destroy(): void;
}
type CloseWatcherConstructor = new () => PlatformCloseWatcher;

const markerOf = (state: unknown): unknown =>
  typeof state === 'object' && state !== null ? (state as Record<string, unknown>)[MARKER] : undefined;

/**
 * Whether the reader stands on an entry that an open layer added only to catch Back. The layer takes it back as it closes (a
 * `popstate` a moment later), so a press that closes the layer AND goes somewhere waits for that step before it goes. An entry left by a
 * layer of before a reload is none: nothing will take it back.
 */
export const standsOnBackEntry = (): boolean => {
  const marker = markerOf(window.history.state);
  return typeof marker === 'string' && layers.includes(marker);
};

/**
 * Handle in-app platform close requests without depending on skippable history entries. A required
 * answer stays open, even when the browser consumes its watcher with a non-cancelable close request.
 * Watchers are never re-armed: a later real browser departure belongs to the Requests host, which
 * re-lists waiting Requests on return. Engines without CloseWatcher get one best-effort history entry.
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
      layers.push(token);
      const CloseWatcher = (window as Window & { CloseWatcher?: CloseWatcherConstructor }).CloseWatcher;
      if (CloseWatcher !== undefined) {
        const watcher = new CloseWatcher();
        watcher.addEventListener('cancel', event => {
          if (layers.at(-1) !== token || !dismissibleRef.current) event.preventDefault();
        });
        watcher.addEventListener('close', () => {
          if (layers.at(-1) === token && dismissibleRef.current) dismissRef.current();
        });
        release = () => {
          watcher.destroy();
          layers.splice(layers.indexOf(token), 1);
        };
        return;
      }
      const kept =
        typeof window.history.state === 'object' && window.history.state !== null ? window.history.state : {};
      window.history.pushState({ ...kept, [MARKER]: token }, '');
      let pushed = true;
      const onPop = (): void => {
        if (!pushed || layers.at(-1) !== token || markerOf(window.history.state) === token) return;
        pushed = false;
        if (dismissibleRef.current) dismissRef.current();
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
