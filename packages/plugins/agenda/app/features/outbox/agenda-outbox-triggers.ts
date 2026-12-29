/**
 * What makes the outbox try again besides its own backoff: the browser's "network is back". (The event feed coming live is
 * heard where a client is, by the host and by the runtime; see `agenda-outbox-host.ts`.)
 */

import type { AgendaOutbox } from './agenda-outbox.ts';

/** The page's own signs that a person leaves it: hidden (another tab, another app, a locked phone) or taken away. */
export interface LeavingSource {
  readonly visibilityState?: string;
  readonly addEventListener?: (type: string, listener: () => void) => void;
  readonly removeEventListener?: (type: string, listener: () => void) => void;
}

/**
 * Sends what waits for an Undo the moment the page is hidden or left: nobody can press Undo then, and a phone may never wake this page
 * again. Returns the way to stop.
 */
export const watchLeaving = (
  outbox: Pick<AgendaOutbox, 'sendHeld'>,
  source: LeavingSource | undefined = globalThis.document,
  frame: LeavingSource = globalThis as LeavingSource,
): (() => void) => {
  const hidden = (): void => {
    if (source?.visibilityState === 'hidden') outbox.sendHeld();
  };
  const left = (): void => outbox.sendHeld();
  source?.addEventListener?.('visibilitychange', hidden);
  frame.addEventListener?.('pagehide', left);
  return () => {
    source?.removeEventListener?.('visibilitychange', hidden);
    frame.removeEventListener?.('pagehide', left);
  };
};

export interface OnlineSource {
  readonly addEventListener?: (type: 'online', listener: () => void) => void;
  readonly removeEventListener?: (type: 'online', listener: () => void) => void;
}

/** Sends everything that waits the moment the browser says it is online. Returns the way to stop. */
export const watchOnline = (
  outbox: Pick<AgendaOutbox, 'drainAll'>,
  source: OnlineSource = globalThis as OnlineSource,
): (() => void) => {
  const online = (): void => void outbox.drainAll();
  source.addEventListener?.('online', online);
  return () => source.removeEventListener?.('online', online);
};
