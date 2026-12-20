import { useEffect, useRef } from 'react';
import type { DaemonDraftStore } from './drafts.ts';
import type { DaemonFerretScope } from './seam.ts';

/** How long the box waits after the last key before it writes the draft to this device. */
const SAVE_AFTER_MS = 400;

/**
 * Keeps the box's words in this device's saved draft: 400 ms after the last key, and AT ONCE when the composer goes.
 *
 * A composer that is drawn again (the shell can swap the tree around it when a connection drops or comes back) starts from
 * the saved draft. Cancelling the pending write on unmount threw away whatever was typed in the last 400 ms: the new box
 * came back with the older saved words, and a tap sent those instead (F8188). So the words on screen when it goes are
 * written before it goes.
 *
 * The same holds when the PAGE goes: a reload inside the 400 ms (the failure card's Reload, the browser's own) used to bring
 * the box back with the older saved words and drop the newer suffix. The page hides before it goes, so the pending write is
 * made on `pagehide`, and `flushPendingDrafts` makes it by name for a caller that reloads the page itself.
 */
const pendingWrites = new Set<() => void>();

/** Writes every box's words that are still waiting for their 400 ms save, now and synchronously. */
export const flushPendingDrafts = (): void => {
  for (const write of [...pendingWrites]) write();
};

export const useSavedDraft = (store: Pick<DaemonDraftStore, 'save'>, scope: DaemonFerretScope, draft: string): void => {
  const unsaved = useRef<{ readonly scope: DaemonFerretScope; readonly text: string } | null>(null);
  useEffect(() => {
    unsaved.current = { scope, text: draft };
    const timer = setTimeout(() => {
      store.save(scope, draft);
      unsaved.current = null;
    }, SAVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [draft, store, scope]);
  useEffect(() => {
    const write = (): void => {
      const left = unsaved.current;
      unsaved.current = null;
      if (left !== null) store.save(left.scope, left.text);
    };
    pendingWrites.add(write);
    window.addEventListener('pagehide', write);
    return () => {
      pendingWrites.delete(write);
      window.removeEventListener('pagehide', write);
      write();
    };
  }, [store]);
};
