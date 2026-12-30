import { createElement, type ReactElement, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DRAFT_MAX_CHARS } from '../../contract/index.ts';
import { daemonFerretKey } from './seam.ts';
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
 * The same holds when the SAME box goes on to another ferret or item inside the 400 ms (an answer does that at once): what it leaves is written then.
 *
 * The same holds when the PAGE goes: a reload inside the 400 ms (the failure card's Reload, the browser's own) used to bring
 * the box back with the older saved words and drop the newer suffix. The page hides before it goes, so the pending write is
 * made on `pagehide`, and `flushPendingDrafts` makes it by name for a caller that reloads the page itself.
 *
 * ONLY WORDS THIS BOX CHANGED ARE WRITTEN. A box starts from what it LOADED (the saved draft of its ferret, or the words it was
 * drawn with) and that is its baseline; a second view of the same ferret (another tab) may save newer words under the same key
 * at any time, and a box that never changed anything must not write its loaded words back over them, or delete them with an
 * empty box. A write is made only when the words differ from the baseline, and then they become the baseline; a flush also
 * cancels the pending timer, so the same words are not written twice and nothing is written 400 ms after a flush.
 */
interface Pending {
  /** The ferret and the words the box has now. */
  latest: { readonly scope: DaemonFerretScope; readonly text: string };
  /** What this box last loaded or wrote for that ferret: the words a write would not change. */
  baseline: { readonly key: string; readonly text: string };
  timer: ReturnType<typeof setTimeout> | null;
  /** Words of the ferret this box has just left, not written yet. */
  left?: { readonly scope: DaemonFerretScope; readonly text: string } | undefined;
  /** Told whether this device kept the words. */
  tell: (kept: boolean) => void;
}

const pendingWrites = new Set<() => void>();

/** Writes every box's words that are still waiting for their 400 ms save, now and synchronously. */
export const flushPendingDrafts = (): void => {
  for (const write of [...pendingWrites]) write();
};

/** Writes the box's words only when this box changed them, and cancels the pending timer either way. */
const writeIfChanged = (store: Pick<DaemonDraftStore, 'save'>, now: Pending): void => {
  if (now.timer !== null) clearTimeout(now.timer);
  now.timer = null;
  if (now.baseline.text === now.latest.text) return;
  const kept = store.save(now.latest.scope, now.latest.text);
  // Up to the shared draft's own limit the machine holds the words as well, so a browser that keeps nothing loses nothing.
  now.tell(kept || now.latest.text.length <= DRAFT_MAX_CHARS);
  now.baseline = { key: now.baseline.key, text: now.latest.text };
};

/** Answers the one line to show by the box while this device cannot keep its words, else `null`. */
export const useSavedDraft = (
  store: Pick<DaemonDraftStore, 'save'>,
  scope: DaemonFerretScope,
  draft: string,
): ReactElement | null => {
  const key = daemonFerretKey(scope);
  const [lost, setLost] = useState<string | null>(null);
  const state = useRef<Pending>({
    latest: { scope, text: draft },
    baseline: { key, text: draft },
    timer: null,
    tell: kept => setLost(kept ? null : state.current.baseline.key),
  });
  const now = state.current;
  // The first words a box has for a ferret are the ones it loaded, not ones it typed.
  if (now.baseline.key !== key) {
    if (now.baseline.text !== now.latest.text) now.left = now.latest;
    now.baseline = { key, text: draft };
  }
  now.latest = { scope, text: draft };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is when there is something to write
  useLayoutEffect(() => {
    const { left } = now;
    now.left = undefined;
    if (left !== undefined) store.save(left.scope, left.text);
  }, [now, key, store]);
  useEffect(() => {
    if (now.baseline.text === draft) return undefined;
    now.timer = setTimeout(() => writeIfChanged(store, now), SAVE_AFTER_MS);
    return () => {
      if (now.timer !== null) clearTimeout(now.timer);
      now.timer = null;
    };
  }, [now, draft, store]);
  useEffect(() => {
    const write = (): void => writeIfChanged(store, now);
    pendingWrites.add(write);
    window.addEventListener('pagehide', write);
    return () => {
      pendingWrites.delete(write);
      window.removeEventListener('pagehide', write);
      write();
    };
  }, [now, store]);
  return lost !== key
    ? null
    : createElement(
        'p',
        { className: 'fy-composer-presence', 'data-composer-unkept': '', role: 'status' },
        'This text is too long to keep on this device. A reload would lose it.',
      );
};
