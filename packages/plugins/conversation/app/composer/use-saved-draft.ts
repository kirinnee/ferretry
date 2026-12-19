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
 */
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
  useEffect(
    () => () => {
      const left = unsaved.current;
      unsaved.current = null;
      if (left !== null) store.save(left.scope, left.text);
    },
    [store],
  );
};
