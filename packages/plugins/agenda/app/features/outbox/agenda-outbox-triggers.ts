/**
 * What makes the outbox try again besides its own backoff: the browser's "network is back". (The event feed coming live is
 * heard where a client is, by the host and by the runtime; see `agenda-outbox-host.ts`.)
 */

import type { AgendaOutbox } from './agenda-outbox.ts';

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
