/**
 * THE REQUESTS MODAL'S SMALL STORES: who may show the modal now (the seat), which ask a tap named (taps), and the one
 * plain signal "a Requests modal is open". Module-level because they join several hosts (one per paired machine) and a
 * tap that arrives before any host has mounted.
 *
 * Nothing here reads, keeps or logs a value: an ask id and a machine id are all a tap holds.
 */
import { openRequest, requestOpens } from '@ferretry/app';
import { askFromUrl } from './requests-model.ts';

/**
 * The page-wide signal that a Requests modal is on screen: this attribute on `<html>`, present while any machine's modal
 * is open and absent otherwise. A plain DOM fact so other parts of the app (the browser panel's page reveal) can leave
 * the phone's panels alone while the owner is typing a sign-in, without importing anything from Asks.
 */
export const REQUESTS_MODAL_ATTRIBUTE = 'data-fy-input-modal';

let openModals = 0;

/** Marks one modal open; the returned function marks it closed (once). The attribute follows the count. */
export function holdModalSignal(): () => void {
  openModals += 1;
  document.documentElement.setAttribute(REQUESTS_MODAL_ATTRIBUTE, 'open');
  let released = false;
  return () => {
    if (released) return;
    released = true;
    openModals -= 1;
    if (openModals <= 0) {
      openModals = 0;
      document.documentElement.removeAttribute(REQUESTS_MODAL_ATTRIBUTE);
    }
  };
}

/**
 * Which card a tap asked for, per machine, until the modal of that machine takes it. The shell keeps it (`openRequest` and
 * `requestOpens` in `@ferretry/app`: the one open dispatch any plugin may call, and it can come before the modal has
 * mounted): an ask id and nothing else.
 */
export const tappedAsks = {
  /** A tap on `daemon` named `ask` (the same dispatch as the shell's `openRequest`). */
  want: (daemon: string, ask: string): void => openRequest({ daemon, ask }),
  take: requestOpens.take,
  subscribe: requestOpens.subscribe,
};

/**
 * WHO MAY SHOW A MODAL NOW. The shell mounts one modal host per paired machine, and every open dialog makes every other
 * element of the page `inert`, so two machines' dialogs open together would each lock the other out (no tap or key
 * reaches either). One modal at a time, app-wide: a host that has a card joins the queue, the first in the queue shows
 * its card, and the next shows its own once that one has closed. A host keeps its own cards and keeps reading while it
 * waits; only the drawing waits.
 */
const seatQueue: string[] = [];
const seatListeners = new Set<() => void>();
const seatChanged = (): void => {
  for (const listener of [...seatListeners]) listener();
};

export const modalSeat = {
  /** `daemon` has a card to show: it joins the back of the queue (once). The returned function leaves it (once). */
  join(daemon: string): () => void {
    if (!seatQueue.includes(daemon)) {
      seatQueue.push(daemon);
      seatChanged();
    }
    return () => {
      const at = seatQueue.indexOf(daemon);
      if (at === -1) return;
      seatQueue.splice(at, 1);
      seatChanged();
    };
  },
  /** Whether `daemon` is the machine whose modal is on screen now. */
  holds: (daemon: string): boolean => seatQueue[0] === daemon,
  subscribe(listener: () => void): () => void {
    seatListeners.add(listener);
    return () => seatListeners.delete(listener);
  },
};

/** The Agenda's own page of a machine. It reads the item from the address itself, so the address stays as it is there. */
const AGENDA_PAGE = /(?:^|\/)d\/[^/]+\/agenda\/?$/u;

let coldAsk: { readonly daemon: string; readonly ask: string } | 'none' | undefined;

/**
 * The ask a notification named by opening the app COLD: with no window open the worker opens the routed address itself
 * (`/d/<machine>?ask=A7` for a Request, `/d/<machine>/…/chat?ask=A7` for an agenda ask), so no tap is ever told to the page (`notificationOpened` only hears a running app).
 * Read once, the first time any machine's host mounts, and handed only to the machine the address names. It is taken
 * out of the address the moment it is handed over, so a reload or a copied link does not open the card again. On the Agenda's own page
 * (`/d/<machine>/agenda?ask=A7`: a plan or another item) nothing is read or taken out: that page opens the item.
 */
export function takeColdAsk(daemon: string): string | undefined {
  if (coldAsk === undefined) {
    const place = typeof window === 'undefined' ? undefined : window.location;
    const named = place === undefined ? null : /(?:^|\/)d\/([^/]+)(?:\/|$)/u.exec(place.pathname)?.[1];
    const ask = place === undefined || AGENDA_PAGE.test(place.pathname) ? undefined : askFromUrl(place.href);
    let machine: string | undefined;
    try {
      machine = named == null ? undefined : decodeURIComponent(named);
    } catch {
      machine = undefined;
    }
    coldAsk = machine === undefined || ask === undefined ? 'none' : { daemon: machine, ask };
  }
  if (coldAsk === 'none' || coldAsk.daemon !== daemon) return undefined;
  const { ask } = coldAsk;
  coldAsk = 'none';
  const url = new URL(window.location.href);
  url.searchParams.delete('ask');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  return ask;
}

/** Forgets what {@link takeColdAsk} read, so the next call reads the address again (tests only). */
export function forgetColdAsk(): void {
  coldAsk = undefined;
}
