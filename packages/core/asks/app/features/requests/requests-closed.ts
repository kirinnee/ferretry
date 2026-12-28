/**
 * WHAT THE OWNER PUT OFF, remembered for this browser tab only: the ids of the cards whose window was closed ("Not now") and of
 * the cards whose quiet bar was put away. Ids only, never a title, a value or a name: nothing the owner typed or a ferret said.
 * A reload or a page change brings the tab back to the same answer, so closed stays closed. An id is forgotten the moment its
 * request is settled (the host prunes it), so the store never grows past what is waiting.
 *
 * Session storage can be refused (a private window, a full disk): then nothing is remembered and nothing fails.
 */

export type ClosedPart = 'window' | 'bar';

const keyOf = (daemon: string, part: ClosedPart): string => `fy.requests.closed.${part}.${daemon}`;

/** The ids remembered for this machine and part; an unreadable or foreign value reads as none. */
export function readClosed(daemon: string, part: ClosedPart): Set<string> {
  try {
    const raw = globalThis.sessionStorage?.getItem(keyOf(daemon, part));
    const parsed: unknown = raw === null || raw === undefined ? [] : JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

/** Remembers these ids (and forgets every other). An empty set removes the entry. */
export function writeClosed(daemon: string, part: ClosedPart, ids: ReadonlySet<string>): void {
  try {
    if (ids.size === 0) globalThis.sessionStorage?.removeItem(keyOf(daemon, part));
    else globalThis.sessionStorage?.setItem(keyOf(daemon, part), JSON.stringify([...ids]));
  } catch {
    // Nothing is remembered; the window still never opens by itself again in this load.
  }
}
