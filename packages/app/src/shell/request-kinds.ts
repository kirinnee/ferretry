/**
 * THE REQUEST SEAM: what one plugin tells the one Requests modal (Asks' `shell.background` host) about the cards it
 * owns, so Asks draws the queue and nobody imports the owner.
 *
 * A KIND is a plugin's source of waiting cards on ONE machine: it reads them with its own background client, says when
 * they changed, and each card draws itself. The host asks no kind what is inside a card: it keeps ONE QUEUE, the
 * oldest first, whatever a card is about.
 *
 * The registry is per machine and holds only what a mounted kind gave it: a plugin registers from a background view
 * (`useRegisterRequestKind`), which mounts once per paired machine and unmounts with it. Nothing is persisted, and a card
 * carries facts and prompts only, never a value the owner types.
 */
import { type ReactNode, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { controlState, useViewPlace } from './view-place.tsx';

/** Where a card is drawn: the Requests window, the chat of the ferret that asks, an item of the agenda, a list. */
export type RequestSurface = 'window' | 'chat' | 'item' | 'list';

/** What a card hands its own drawing: it is finished (sent, refused or cancelled), or wants the list read again. */
export interface RequestCardHooks {
  /** `yes`: the press was a yes whose answer had not come back when the card went (a merge): it is done only if the machine's record says yes. */
  readonly onDone: (only?: 'yes') => void;
  readonly onRefresh: () => void;
  /**
   * The machine took HIS press on this device: the words he left in the host's message box now follow it as his message to the ferret. Said by a kind once, where the
   * answer counted, and never where the card only goes away (another device decided, it ran out, it only opened a page) or the answer was refused.
   */
  readonly onTaken?: () => void;
  /**
   * Puts the WHOLE batch off as the window's own "Later" does, so a card that sends the person to a page (Open) leaves that page in
   * sight: the window goes, the bar keeps the line of what still waits, and nothing is answered. Only the window gives it.
   */
  readonly later?: () => void;
  /** Where it is drawn now; absent: the window. Every place draws the same card, so a kind asks this only for what cannot fit there. */
  readonly surface?: RequestSurface;
}

/** One waiting card, as the host orders and shows it. */
export interface RequestCard {
  /** Unique on this machine (a request id): the host tells cards apart by it. */
  readonly key: string;
  /** The ask (agenda item) this card was raised as, `A3`: the id a notification tap names. */
  readonly ask?: string;
  /** The ferret that asks (its session id): its chat draws the card at the place where it asked. Absent: no ferret asks. */
  readonly from?: string;
  /**
   * The card holds no field to type in and shows no value, no password and no code, so it may be drawn WHOLE outside the window too: in a chat,
   * on an item, in a list. A kind must SAY so: left out, every place but the window draws only "Open the request", so a new kind can never show a
   * code in a chat because somebody forgot a line.
   */
  readonly anywhere?: true;
  /**
   * Whether the card still waits for an answer. A card past it (sent, delivering, refused) stays on screen while it is the
   * one shown, so it can say what happened, but is never offered next.
   */
  readonly pending: boolean;
  /**
   * Its Request is answered, and the card still has a press of its own (the Undo of a change that was allowed): the chat, an item and a list draw the card
   * whole, in place of the line that says how the Request ended, for as long as the machine lists it.
   */
  readonly afterwards?: true;
  /** The ask was raised as a notice, so the machine's counts of what waits on the owner leave it out: a page that compares the two must too. */
  readonly raisedAsNotice?: true;
  /**
   * ISO instant the card runs out, for one that lives only minutes (a code, an approval on the phone). It moves nothing: while it waits behind another card,
   * the window says how long it has left and opens it on a press.
   */
  readonly runsOutAt?: string;
  /** ISO instant the card was raised: its place in the one queue, the oldest first. */
  readonly raisedAt: string;
  /**
   * The request is the PERSON'S OWN change (a switch they pressed): its window opens at once, but only on the device where they pressed
   * (a press in the last seconds); on their other devices it waits in the list.
   */
  readonly own?: true;
  /** This device may not answer it (its access is limited), so its window never opens by itself here: it waits in the lists, and a press on it shows it. */
  readonly notHere?: true;
  /** What the card is about, as a version (an etag): the half second of dead buttons starts again when it changes. Absent: the key says it. */
  readonly version?: string;
  /** The heading words. */
  readonly title: string;
  /** A card older than this many ms is {@link observe}d the moment it opens. Absent: never. */
  readonly staleAfterMs?: number;
  /** Looks at the card's target again (the daemon re-observes a stale one); the host reads the list again after. */
  readonly observe?: () => Promise<void>;
  /** Once done, the card leaves by itself after this many ms when nothing else waits. Absent: it stays until it is closed. */
  readonly leaveAfterMs?: number;
  /**
   * The daemon drops this card before it answers the press, and what came of it is said on the card: the window keeps it, the only one too,
   * while that answer is on its way. Such a card calls `onRefresh` after EVERY press that did not go through. Absent: the window closes.
   */
  readonly staysForAnswer?: true;
  /** Draws the card (an `embedded` form; the host draws the dialog around it). */
  readonly render: (hooks: RequestCardHooks) => ReactNode;
}

/** One plugin's source of cards on one machine. */
export interface RequestKind {
  /** The pending cards of this machine, read quietly (it never raises a passkey prompt). */
  readonly list: () => Promise<readonly RequestCard[]>;
  /** Calls `changed` whenever the cards may have changed; the returned function stops it. */
  readonly subscribe?: (changed: () => void) => () => void;
  /** Stands for kinds whose part of the app is closed on this machine: it lists none, and no page may say then that nothing waits. */
  readonly closed?: true;
}

const kinds = new Map<string, Map<string, RequestKind>>();
const listeners = new Set<() => void>();
const NONE: readonly RequestKind[] = [];
const snapshots = new Map<string, readonly RequestKind[]>();

const announce = (daemon: string): void => {
  snapshots.set(daemon, [...(kinds.get(daemon)?.values() ?? [])]);
  for (const listener of [...listeners]) listener();
};

/** Registers `kind` as `id` on `daemon` until the returned function runs (once). A later kind of the same id replaces it. */
function registerRequestKind(daemon: string, id: string, kind: RequestKind): () => void {
  const own = kinds.get(daemon) ?? new Map<string, RequestKind>();
  kinds.set(daemon, own);
  own.set(id, kind);
  announce(daemon);
  return () => {
    if (own.get(id) !== kind) return;
    own.delete(id);
    announce(daemon);
  };
}

/** The kind on a device that may not answer it: every card says so, and the machine is asked nothing more for it. */
const elsewhere = (kind: RequestKind): RequestKind => ({
  ...kind,
  list: async () => (await kind.list()).map(card => ({ ...card, notHere: true as const })),
});

/**
 * For a background view: registers the kind while it is mounted. `kind` should be stable between renders. `press`: the route its answers go to. Where
 * the machine said that this device may not have it, no window opens by itself and the card says so in the place of its answers (`RequestAnswer`).
 */
export function useRegisterRequestKind(daemon: string, id: string, kind: RequestKind, press?: string): void {
  const place = useViewPlace();
  const refused = press !== undefined && place !== null && !controlState(place.authorityOf(press)).shown;
  const given = useMemo(() => (refused ? elsewhere(kind) : kind), [kind, refused]);
  useEffect(() => registerRequestKind(daemon, id, given), [daemon, id, given]);
}

/** The kinds registered on `daemon`, re-read when one registers or leaves. */
export function useRequestKinds(daemon: string): readonly RequestKind[] {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshots.get(daemon) ?? NONE,
    () => NONE,
  );
}

// ─── which asks have a card ───────────────────────────────────────────────────────────────────────────────────────

const carded = new Map<string, ReadonlySet<string>>();
const cardedListeners = new Set<() => void>();
const NO_ASKS: ReadonlySet<string> = new Set();

/**
 * For the Requests modal only: the asks (`A3`) that have a waiting card on `daemon` right now. The modal reads every kind anyway, so a list of
 * Requests learns here which of them open a card, and reads nothing itself. An empty list when the modal goes.
 */
export function publishRequestCards(daemon: string, asks: readonly string[]): void {
  const before = carded.get(daemon) ?? NO_ASKS;
  if (before.size === asks.length && asks.every(ask => before.has(ask))) return;
  carded.set(daemon, new Set(asks));
  for (const listener of [...cardedListeners]) listener();
}

/** The asks that open a card on top on `daemon` ({@link openRequest}); any other Request is read on its own page. */
export function useRequestCardAsks(daemon: string): ReadonlySet<string> {
  return useSyncExternalStore(
    listener => {
      cardedListeners.add(listener);
      return () => cardedListeners.delete(listener);
    },
    () => carded.get(daemon) ?? NO_ASKS,
    () => NO_ASKS,
  );
}

// ─── the one list every place draws from ─────────────────────────────────────────────────────────────────────────

/** What the Requests window has read on one machine, handed to every other place that draws a card: one reader, one list. */
export interface RequestFeed {
  /** Every card the kinds list, also one that is drawn on a page right now. */
  readonly cards: readonly RequestCard[];
  /** Kinds that have not answered yet, and kinds that could not be read: while there is one, a card that is not here may still wait. */
  readonly reading: number;
  readonly failed: number;
  /** Reads every kind again. */
  readonly read: () => void;
}

const feeds = new Map<string, RequestFeed>();
const feedListeners = new Set<() => void>();

/** For the Requests window only, which reads every kind anyway. `undefined` when it goes. */
export function publishRequestFeed(daemon: string, feed: RequestFeed | undefined): void {
  if (feed === undefined) feeds.delete(daemon);
  else feeds.set(daemon, feed);
  if (feed !== undefined) endAnswered(daemon, feed.cards);
  for (const listener of [...feedListeners]) listener();
}

/** The cards of `daemon`, as the window read them; `undefined` until it has mounted. */
export function useRequestFeed(daemon: string): RequestFeed | undefined {
  return useSyncExternalStore(
    listener => {
      feedListeners.add(listener);
      return () => feedListeners.delete(listener);
    },
    () => feeds.get(daemon),
    () => undefined,
  );
}

// ─── which asks are drawn on the page ─────────────────────────────────────────────────────────────────────────────

/** One place that draws an ask's card: how it brings that card into view when a notice for the ask is tapped. */
type Holder = { readonly reveal: (() => void) | undefined; readonly title: string | undefined };

const drawn = new Map<string, Map<string, Set<Holder>>>();
const drawnListeners = new Set<() => void>();
const titleListeners = new Set<() => void>();
const NOT_DRAWN: ReadonlySet<string> = new Set();
const drawnSnapshots = new Map<string, ReadonlySet<string>>();

/** How long a page may say "my card is coming" before the window stops waiting for it: an ask is never hidden by a page that does not draw it. */
export const COMING_MS = 3_000;
/** The pages that have said their card for an ask is COMING (not read yet), per machine and ask, each with its timer. */
const coming = new Map<string, Map<string, Set<{ timer: ReturnType<typeof setTimeout> | undefined }>>>();

/** The requests answered on a page that the list still holds, per machine and ask ({@link holdAnsweredRequest}). */
const answered = new Map<
  string,
  Map<string, { readonly version: string; readonly timer: ReturnType<typeof setTimeout> }>
>();

const announceDrawn = (daemon: string): void => {
  // On the screen = held by a card that has read, coming from a page that is about to draw it, or just answered on one.
  const now = new Set([drawn, coming, answered].flatMap(places => [...(places.get(daemon)?.keys() ?? [])]));
  const before = drawnSnapshots.get(daemon) ?? NOT_DRAWN;
  // The snapshot keeps its identity while the set of asks does not change (a second place holding one is not a change).
  if (before.size === now.size && [...now].every(ask => before.has(ask))) return;
  drawnSnapshots.set(daemon, now);
  for (const listener of [...drawnListeners]) listener();
};

/**
 * "THIS ASK OF THIS MACHINE IS ON THE SCREEN NOW": a page that draws an ask's own card holds it while that card is mounted
 * and has READ its request, and gives it back at unmount. It is COUNTED: two places can hold one ask (the item's page and the
 * chat), and it is on screen until the last lets go. The Requests modal leaves a held ask out of its queue so the same card is
 * never drawn twice, and takes it back when the page goes. `reveal` is how this place brings the card into view when the ask is
 * tapped ({@link openRequest}); `title` is the words the card calls itself, which the ask's own page may use as its title in place of
 * the list's fixed sentence. Only an ask id, a machine id and those words pass here, never a value.
 */
export function holdRequestOnScreen(daemon: string, ask: string, reveal?: () => void, title?: string): () => void {
  const asks = drawn.get(daemon) ?? new Map<string, Set<Holder>>();
  drawn.set(daemon, asks);
  const holders = asks.get(ask) ?? new Set<Holder>();
  asks.set(ask, holders);
  const holder: Holder = { reveal, title };
  holders.add(holder);
  // The card has read: what was coming has come.
  endComing(daemon, ask);
  announceDrawn(daemon);
  for (const listener of [...titleListeners]) listener();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders.delete(holder);
    if (holders.size === 0) asks.delete(ask);
    announceDrawn(daemon);
    for (const listener of [...titleListeners]) listener();
  };
}

/** What a card is about, as one word: another request, or another version of it, is another thing to press. */
export const requestVersion = (card: RequestCard): string => `${card.key}@${card.version ?? ''}`;

const lists = (cards: readonly RequestCard[], ask: string, version: string): boolean =>
  cards.some(card => card.pending && card.ask === ask && requestVersion(card) === version);

/** Forgets the answered ones the list holds no more, or holds as another version. */
function endAnswered(daemon: string, cards: readonly RequestCard[]): void {
  for (const [ask, one] of [...(answered.get(daemon) ?? [])])
    if (!lists(cards, ask, one.version)) letGoAnswered(daemon, ask);
}

function letGoAnswered(daemon: string, ask: string): void {
  const one = answered.get(daemon)?.get(ask);
  if (one === undefined) return;
  clearTimeout(one.timer);
  answered.get(daemon)?.delete(ask);
  announceDrawn(daemon);
}

/**
 * "THIS REQUEST WAS JUST ANSWERED ON A PAGE": the list was read before the press and still holds it, so without this the window would take it as a
 * request that stands on no page, and open with the very card just answered. Not a hold of the card: an item goes to the next one with the press,
 * and its card is gone. It ends when the list lets the request go or holds another version of it, when somebody opens the request, and after `ms` in
 * any case: an answer that did not count is never hidden.
 */
export function holdAnsweredRequest(daemon: string, card: RequestCard, ms: number): void {
  const { ask } = card;
  const version = requestVersion(card);
  if (ask === undefined || !lists(feeds.get(daemon)?.cards ?? [], ask, version)) return;
  const asks = answered.get(daemon) ?? new Map();
  answered.set(daemon, asks);
  clearTimeout(asks.get(ask)?.timer);
  asks.set(ask, { version, timer: setTimeout(() => letGoAnswered(daemon, ask), ms) });
  announceDrawn(daemon);
}

/** Ends every `coming` of `ask` on `daemon` (timers stopped); the caller announces. */
function endComing(daemon: string, ask: string): void {
  const soon = coming.get(daemon)?.get(ask);
  if (soon === undefined) return;
  for (const each of soon) if (each.timer !== undefined) clearTimeout(each.timer);
  coming.get(daemon)?.delete(ask);
}

/**
 * "THE CARD IS COMING": the ask's page knows from its address which ask it will draw, so it says so from its first frame, and the
 * Requests window leaves that ask out as if it were held (the window reads its list as fast as the card reads its request, and
 * would otherwise stand for a frame or two before it goes). It ends at once when a card holds the ask ({@link holdRequestOnScreen}),
 * when the card says it will not come ({@link settleRequestComing}: no request, gone, failed), when the page goes (the returned
 * function), and after {@link COMING_MS} in any case: then the window opens as it would have. Only an ask id and a machine id.
 */
export function expectRequestOnScreen(daemon: string, ask: string): () => void {
  const asks = coming.get(daemon) ?? new Map<string, Set<{ timer: ReturnType<typeof setTimeout> | undefined }>>();
  coming.set(daemon, asks);
  const soon = asks.get(ask) ?? new Set<{ timer: ReturnType<typeof setTimeout> | undefined }>();
  asks.set(ask, soon);
  const one: { timer: ReturnType<typeof setTimeout> | undefined } = { timer: undefined };
  const leave = (): void => {
    if (!soon.has(one)) return;
    if (one.timer !== undefined) clearTimeout(one.timer);
    soon.delete(one);
    if (soon.size === 0 && asks.get(ask) === soon) asks.delete(ask);
    announceDrawn(daemon);
  };
  one.timer = setTimeout(leave, COMING_MS);
  soon.add(one);
  announceDrawn(daemon);
  return leave;
}

/** The card for `ask` will not come (the request is gone, failed, or is none): the window may show it now. */
export function settleRequestComing(daemon: string, ask: string): void {
  if (coming.get(daemon)?.get(ask) === undefined) return;
  endComing(daemon, ask);
  announceDrawn(daemon);
}

/** For the ask's page: says the card of `ask` is coming while `expecting`, until it is held, settled, or {@link COMING_MS} passed. */
export function useRequestComing(daemon: string, ask: string, expecting: boolean): void {
  useEffect(() => (expecting ? expectRequestOnScreen(daemon, ask) : undefined), [daemon, ask, expecting]);
}

/** Whether a card has READ its request and holds `ask` of `daemon` (a coming card does not count): what the ask's page draws by. */
export function useRequestHeld(daemon: string, ask: string): boolean {
  return useSyncExternalStore(
    listener => {
      titleListeners.add(listener);
      return () => titleListeners.delete(listener);
    },
    () => drawn.get(daemon)?.has(ask) === true,
    () => false,
  );
}

/** For a card's page: holds `ask` on `daemon` while mounted and while `ask` is defined (a card that has not read its request holds nothing). */
export function useRequestOnScreen(
  daemon: string | undefined,
  ask: string | undefined,
  reveal?: () => void,
  title?: string,
): void {
  const bring = useRef(reveal);
  bring.current = reveal;
  useEffect(() => {
    if (daemon === undefined || ask === undefined) return undefined;
    return holdRequestOnScreen(daemon, ask, () => bring.current?.(), title);
  }, [daemon, ask, title]);
}

/** The words the card drawn for `ask` on `daemon` calls itself (its own title), when one is on the page and gave any. */
export function useRequestOnScreenTitle(daemon: string, ask: string): string | undefined {
  return useSyncExternalStore(
    listener => {
      titleListeners.add(listener);
      return () => titleListeners.delete(listener);
    },
    () => {
      const holders = drawn.get(daemon)?.get(ask);
      if (holders === undefined) return undefined;
      for (const holder of [...holders].reverse()) if (holder.title !== undefined) return holder.title;
      return undefined;
    },
    () => undefined,
  );
}

/** For the Requests modal: the asks drawn on the page on `daemon` right now, or about to be (coming). */
export function useRequestsOnScreen(daemon: string): ReadonlySet<string> {
  return useSyncExternalStore(
    listener => {
      drawnListeners.add(listener);
      return () => drawnListeners.delete(listener);
    },
    () => drawnSnapshots.get(daemon) ?? NOT_DRAWN,
    () => NOT_DRAWN,
  );
}

/** Whether `ask` of `daemon` is drawn on the page now, or coming (read when a tap or an open arrives). */
export function isRequestOnScreen(daemon: string, ask: string): boolean {
  return drawnSnapshots.get(daemon)?.has(ask) === true;
}

// ─── opening one Request ──────────────────────────────────────────────────────────────────────────────────────────

/** One Request, named: the machine it waits on and the ask (`A3`) it was raised as. */
export interface AskRef {
  readonly daemon: string;
  readonly ask: string;
}

const wanted = new Map<string, string>();
const openListeners = new Set<(daemon: string) => void>();

/**
 * Opens the Requests modal on one Request: the entry any plugin's app half uses to show a given ask in the modal
 * (a plugin may not import Asks' app half, so the dispatch lives here, on the shell's public API; Asks' host consumes it).
 * It holds an ask id and nothing else, and it can come before the modal has mounted. An ask whose card is drawn on the page ({@link holdRequestOnScreen}) opens no modal: its card is brought into view. A Request the machine does not list
 * is met with nothing once the modal has read every kind (it never invents a card).
 */
export function openRequest(askRef: AskRef): void {
  // The ask's own card is on the page already: no window opens, the card is brought into view.
  const holders = drawn.get(askRef.daemon)?.get(askRef.ask);
  if (holders !== undefined && holders.size > 0) {
    for (const holder of [...holders].reverse()) {
      if (holder.reveal === undefined) continue;
      holder.reveal();
      return;
    }
    return;
  }
  letGoAnswered(askRef.daemon, askRef.ask);
  wanted.set(askRef.daemon, askRef.ask);
  for (const listener of [...openListeners]) listener(askRef.daemon);
}

/** For the Requests modal only: the opens waiting on a machine, handed out once, and a way to hear the next. */
export const requestOpens = {
  /** The ask `daemon`'s modal has not yet shown, handed out once. */
  take(daemon: string): string | undefined {
    const ask = wanted.get(daemon);
    wanted.delete(daemon);
    return ask;
  },
  subscribe(listener: (daemon: string) => void): () => void {
    openListeners.add(listener);
    return () => openListeners.delete(listener);
  },
};
