import { HELD_FOR_MS, type HoldClock, REAL_CLOCK } from '../router/address.ts';

/**
 * A LINK TAPPED WITH THE INSTALLED APP ALREADY OPEN ARRIVES IN THE RUNNING APP (shell contract S3, the "launch" half).
 *
 * The manifest asks Chrome to open every link to this origin in the installed app (`handle_links: preferred`) and to reuse
 * the window that is open (`launch_handler.client_mode: focus-existing`). Chrome then loads NOTHING: it focuses the window
 * and hands the tapped address to the page in `window.launchQueue`. Until something read that queue the link was lost — no
 * "Connect this device?", no trace in the machine's log. (`navigate-existing` would load the page anew and lose every
 * half-typed word; the manifest stays as it is.)
 *
 * What this file owns is the page's half, shaped like the notification-tap inbox beside it (`worker/notification-open.ts`):
 * {@link LaunchInbox} is created by the entry point BEFORE React mounts, takes what the browser hands over, and holds the
 * latest one until the app's router is up and routes it ({@link openLaunchLink}).
 *
 * NOTHING HERE IS TRUSTED. A launch can carry anything: only an address on THIS origin is ever opened, everything else is
 * ignored. The app's own front door (`/`, `/app/`; what an icon tap launches, with no fragment) names no place, so it moves
 * nothing — a tap on the icon must not throw the reader off the page they were on.
 *
 * THE FRAGMENT IS A LIVE KEY (a pairing or share code). It is held only in this inbox's memory, for at most the same two
 * minutes the address taker holds one; it is handed to the shell's one `AddressTaker` (the same decision an ordinary opening
 * takes) and never written to the address bar, a history entry, storage, a log or an error sentence.
 */

/** One link the browser handed over: a path on this origin, its query, and the fragment (a live key — never logged). */
export interface LaunchOpen {
  readonly pathname: string;
  readonly search: string;
  /** The fragment as it arrived (`#` included), or `''`. */
  readonly hash: string;
  /**
   * The browser's OWN repeat: the link that STARTED this document, queued once more by Chrome in the first moments of its
   * life (it names the address the page was opened with). Never a person's tap after that: a tap always opens. KNOWN LIMIT:
   * only path and query are compared (the fragment is a live key and is never kept), so in those first 3 seconds a DIFFERENT
   * code for the same page is taken for the repeat too.
   */
  readonly repeat?: true;
}

/** The addresses that name no place of their own: where an icon tap lands (the landing page and the app's front door). */
const FRONT_DOORS: ReadonlySet<string> = new Set(['/', '/app', '/app/']);

/** `new URL` (not `URL.parse`, which Chrome before 126 lacks) so the consumer never throws. */
const absoluteUrl = (text: string): URL | null => {
  try {
    return new URL(text);
  } catch {
    return null;
  }
};

/**
 * The open a launch asks for, or `null` for anything else: no address, one that is no address, another origin, or the
 * front door with nothing after it. TOTAL: never throws.
 */
export function launchOpenOf(targetURL: unknown, origin: string): LaunchOpen | null {
  if (typeof targetURL !== 'string' || targetURL === '') return null;
  const url = absoluteUrl(targetURL); // the browser hands an absolute address; a relative string is not one
  // `//host/…` would be read as another host by the router's history write: never an address of ours.
  if (url === null || url.origin !== origin || url.pathname.startsWith('//')) return null;
  const hash = url.hash === '#' ? '' : url.hash;
  if (FRONT_DOORS.has(url.pathname) && url.search === '' && hash === '') return null;
  return { pathname: url.pathname, search: url.search, hash };
}

/** What a browser's `window.launchQueue` offers: one consumer, called with every launch (those before it too). */
interface LaunchQueueLike {
  setConsumer(consumer: (params: { readonly targetURL?: unknown }) => void): void;
}

/**
 * Every launch the browser hands the page, held until the app's router takes it. Only the LATEST unrouted launch is
 * kept: two links before the app is up mean the reader wants the second.
 */
export class LaunchInbox {
  readonly #origin: string;
  readonly #clock: HoldClock;
  /** The address (path and query) this document was opened with, and when the inbox was made. */
  readonly #openedAs: string | undefined;
  readonly #madeAt: number;
  #pending: { readonly open: LaunchOpen; readonly at: number } | null = null;
  #route: ((open: LaunchOpen) => void) | null = null;

  constructor(origin: string, clock: HoldClock = REAL_CLOCK, openedAs?: string) {
    this.#origin = origin;
    this.#clock = clock;
    this.#openedAs = openedAs;
    this.#madeAt = clock.now();
  }

  /** One launch from the browser: routed at once when the app is up, else held — an unusable one is ignored. */
  readonly receive = (params: { readonly targetURL?: unknown } | null | undefined): void => {
    const found = launchOpenOf(params?.targetURL, this.#origin);
    if (found === null) return;
    const open = this.#isOwnRepeat(found) ? { ...found, repeat: true as const } : found;
    if (this.#route !== null) {
      this.#route(open);
      return;
    }
    const held = { open, at: this.#clock.now() };
    this.#pending = held;
    // A live key nobody routed is dropped when the address taker would drop it.
    this.#clock.after(HELD_FOR_MS, () => {
      if (this.#pending === held) this.#pending = null;
    });
  };

  /** A launch in the first moments of the document that names the address it was opened with: Chrome's own repeat. */
  #isOwnRepeat({ pathname, search }: LaunchOpen): boolean {
    return (
      this.#openedAs !== undefined &&
      `${pathname}${search}` === this.#openedAs &&
      this.#clock.now() - this.#madeAt < OWN_REPEAT_MS
    );
  }

  /**
   * Routes every launch through `route` — the one held before anything subscribed first — until the answer is called.
   * The latest subscriber is the one that routes.
   */
  readonly subscribe = (route: (open: LaunchOpen) => void): (() => void) => {
    this.#route = route;
    const held = this.#pending;
    this.#pending = null;
    if (held !== null && this.#clock.now() - held.at < HELD_FOR_MS) route(held.open);
    return () => {
      if (this.#route === route) this.#route = null;
    };
  };
}

/** How long after the inbox is made a launch that names the opening address is taken to be the browser's own repeat. */
const OWN_REPEAT_MS = 3_000;

/** How long after boot a launch of a reloaded document is taken to be the browser's replay of the old one. */
const REPLAY_GRACE_MS = 1_000;

/** Whether this document was loaded by a reload (the navigation timing entry says so). */
const isReload = (browser: object): boolean => {
  try {
    const performance: unknown = Reflect.get(browser, 'performance');
    const entries: unknown = (performance as { getEntriesByType?: (type: string) => unknown })?.getEntriesByType?.(
      'navigation',
    );
    return Array.isArray(entries) && (entries[0] as { type?: unknown } | undefined)?.type === 'reload';
  } catch {
    return false;
  }
};

const isLaunchQueue = (queue: unknown): queue is LaunchQueueLike =>
  typeof queue === 'object' && queue !== null && typeof Reflect.get(queue, 'setConsumer') === 'function';

/**
 * The page's inbox, made from the browser: this origin's, fed by `launchQueue` where the browser has one (Chromium). A
 * browser without it (Firefox, Safari) gets an inbox that is never fed: nothing changes there.
 */
export function browserLaunchLinks(
  page: { readonly location: { readonly origin: string; readonly pathname?: string; readonly search?: string } },
  browser: object,
  clock: HoldClock = REAL_CLOCK,
): LaunchInbox {
  const { origin, pathname, search } = page.location;
  const inbox = new LaunchInbox(origin, clock, pathname === undefined ? undefined : `${pathname}${search ?? ''}`);
  try {
    const queue: unknown = Reflect.get(browser, 'launchQueue');
    if (!isLaunchQueue(queue)) return inbox;
    // Chrome up to 150 hands the LAST launch over again after a reload (our own "newer app" reload included): a launch
    // delivered in the first moments of a document that was RELOADED is that replay, never a tap, and is ignored.
    const replayUntil = isReload(browser) ? clock.now() + REPLAY_GRACE_MS : 0;
    queue.setConsumer(params => {
      if (clock.now() < replayUntil) return;
      inbox.receive(params);
    });
  } catch {
    // A queue that refuses a consumer only costs the launch: the app still boots.
  }
  return inbox;
}
