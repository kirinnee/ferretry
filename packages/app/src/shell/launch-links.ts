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
  #pending: { readonly open: LaunchOpen; readonly at: number } | null = null;
  #route: ((open: LaunchOpen) => void) | null = null;

  constructor(origin: string, clock: HoldClock = REAL_CLOCK) {
    this.#origin = origin;
    this.#clock = clock;
  }

  /** One launch from the browser: routed at once when the app is up, else held — an unusable one is ignored. */
  readonly receive = (params: { readonly targetURL?: unknown } | null | undefined): void => {
    const open = launchOpenOf(params?.targetURL, this.#origin);
    if (open === null) return;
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

const isLaunchQueue = (queue: unknown): queue is LaunchQueueLike =>
  typeof queue === 'object' && queue !== null && typeof Reflect.get(queue, 'setConsumer') === 'function';

/**
 * The page's inbox, made from the browser: this origin's, fed by `launchQueue` where the browser has one (Chromium). A
 * browser without it (Firefox, Safari) gets an inbox that is never fed: nothing changes there.
 */
export function browserLaunchLinks(
  page: { readonly location: { readonly origin: string } },
  browser: object,
  clock: HoldClock = REAL_CLOCK,
): LaunchInbox {
  const inbox = new LaunchInbox(page.location.origin, clock);
  try {
    const queue: unknown = Reflect.get(browser, 'launchQueue');
    if (isLaunchQueue(queue)) queue.setConsumer(inbox.receive);
  } catch {
    // A queue that refuses a consumer only costs the launch: the app still boots.
  }
  return inbox;
}
