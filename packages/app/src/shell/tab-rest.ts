/**
 * WHEN A HIDDEN TAB GIVES BACK ITS CONNECTIONS. A machine's relay has eight places, and every stream a tab holds is one. A tab
 * nobody looks at rests: hidden for {@link TAB_REST_MS} on end with nothing under way, it lets go of the streams that only feed
 * the screen (Device Sync, a chat's live text, the shared message box), each through its own owner, who asks here. Shown again
 * it takes them back at once, each from where it stood.
 *
 * WHAT STAYS OPEN, and is never asked: the machine's requests and its news (`/v1/bus`). Sounds, notifications and the agenda's
 * count come over those two, so a resting tab still rings and counts.
 *
 * WHAT KEEPS A TAB AWAKE ({@link TabRest.keep}): a voice call, words or files in a message box, a message this device has not
 * got rid of yet. One of them in the page keeps every stream of the page.
 */
import { useEffect } from 'react';

/** How long a tab is hidden, with nothing under way, before it rests. */
export const TAB_REST_MS = 30_000;

export interface TabRest {
  /** Nobody looks and nothing is under way: hold no stream that only feeds the screen. */
  resting(): boolean;
  /** Told each time {@link resting} changes. */
  subscribe(listener: () => void): () => void;
  /** Something is under way: the tab does not rest until the returned release is called. */
  keep(): () => void;
}

/** What the rule needs from the page. */
export interface TabRestPage {
  readonly hidden: () => boolean;
  readonly onVisibility: (listener: () => void) => () => void;
  readonly after: (ms: number, run: () => void) => () => void;
}

export function createTabRest(page: TabRestPage): TabRest {
  const listeners = new Set<() => void>();
  let kept = 0;
  let resting = false;
  let cancel: (() => void) | undefined;
  const turn = (next: boolean): void => {
    if (resting === next) return;
    resting = next;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // One owner that cannot take its stream back keeps no other from hearing it.
      }
    }
  };
  const look = (): void => {
    const idle = page.hidden() && kept === 0;
    if (idle && (resting || cancel !== undefined)) return;
    cancel?.();
    cancel = undefined;
    if (!idle) {
      turn(false);
      return;
    }
    cancel = page.after(TAB_REST_MS, () => {
      cancel = undefined;
      // A page that was frozen runs this late, maybe on its way back to the screen.
      if (page.hidden()) turn(true);
    });
  };
  page.onVisibility(look);
  // A tab opened behind another one is hidden from its start.
  look();
  return {
    resting: () => resting,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    keep: () => {
      kept += 1;
      look();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        kept -= 1;
        look();
      };
    },
  };
}

let ofDocument: TabRest | undefined;

/** The page's one {@link TabRest}, made on first use and never ended: it is about the document itself. */
export const documentTabRest = (): TabRest => {
  ofDocument ??= createTabRest({
    hidden: () => globalThis.document?.visibilityState === 'hidden',
    onVisibility: listener => {
      globalThis.document?.addEventListener('visibilitychange', listener);
      return () => globalThis.document?.removeEventListener('visibilitychange', listener);
    },
    after: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  return ofDocument;
};

/** Keeps the tab awake while `underWay` is true and the component is drawn. */
export function useKeepTab(underWay: boolean, tab: TabRest = documentTabRest()): void {
  useEffect(() => (underWay ? tab.keep() : undefined), [underWay, tab]);
}
