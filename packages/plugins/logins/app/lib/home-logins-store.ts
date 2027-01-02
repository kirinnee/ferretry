/**
 * ONE READ OF `GET /v1/logins` FOR THE FIRST PAGE, shared by both of Logins' places on it ("What is left" and the signed-out
 * lines of "Needs you"): one store per client, so two panels cost one request.
 *
 * It reads when the first panel mounts, again when Logins says a login changed or a sign-in finished, and again when the page is
 * shown again after being hidden. The store has no timer, because every open chat holds one too: a panel that draws NUMBERS looks at
 * their age itself (`useListOfNow`, over `times` and `fresh`). A burst of events is one read (`ListRefresh`'s trailing read), and the last
 * panel to leave stops the subscriptions. A failed read keeps the last good list but says so (`newestFailed`): the list may stand, the all-clear may not.
 */
import {
  answeredNow,
  browserListRefreshEnvironment,
  ListRefresh,
  type ListOnPage,
  type ListRefreshEnvironment,
  staleAfterGap,
  useComputerBack,
} from '@ferretry/app';
import { whenBackOnScreen } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useState } from 'react';
import { type LoginList, LoginChanged, LoginSignedIn } from '../../contract/index.ts';
import { readLogins } from './logins-api.ts';

export type HomeLoginsClient = Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>;

/** What the first page knows of the logins: not yet, the list, or that it could not be read. */
export type HomeLoginsRead =
  | { readonly kind: 'reading' }
  /**
   * `checking`: the list is from before the page was left or hidden, and its fresh read is still out.
   * `newestFailed`: the read after this list failed, so the list is old and may be missing a change: lines may stay, an all-clear may not.
   */
  | { readonly kind: 'ready'; readonly list: LoginList; readonly newestFailed?: true; readonly checking?: true }
  | { readonly kind: 'failed' };

/** The shortest gap between two reads: events that arrive together are one read. */
const HOME_LOGINS_MIN_MS = 750;

/** The document seam `whenBackOnScreen` reads: its own type, so the two cannot drift apart. */
export type HomeLoginsDocument = Parameters<typeof whenBackOnScreen>[0];

export class HomeLogins {
  readonly #listeners = new Set<() => void>();
  readonly #refresh: ListRefresh<void>;
  #read: HomeLoginsRead = { kind: 'reading' };
  #watching = 0;
  #stops: (() => void)[] = [];
  /** When the last read that answered did (epoch ms); `undefined` while none has, or after the first one failed. */
  #lastOkAt: number | undefined;
  /** When the read that brought the list LEFT, and when the newest read failed, on the store's own clock. */
  #times: ListOnPage = {};
  #returning = false;
  #loading = false;
  /** The computer came back while a read was out: that answer left before the return, and one more read follows it. */
  #behind = false;
  /** Requests made, for the measure of what opening the page costs. */
  requests = 0;

  constructor(
    private readonly client: HomeLoginsClient,
    private readonly environment: ListRefreshEnvironment = browserListRefreshEnvironment,
    private readonly doc: HomeLoginsDocument = document,
  ) {
    this.#refresh = new ListRefresh(() => this.#load(), environment, HOME_LOGINS_MIN_MS);
  }

  readonly snapshot = (): HomeLoginsRead => this.#read;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Something on screen needs the list: start reading and listening. The answer stops it. */
  watch(): () => void {
    this.#watching += 1;
    if (this.#watching === 1) this.#start();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#watching -= 1;
      if (this.#watching === 0) this.#stop();
    };
  }

  /**
   * The computer came back: read again when the last read failed or was made before `before`. The panels that share this store all
   * hear it in the same moment, so what they ask is gathered into one read.
   */
  back(before: number): void {
    if (this.#returning || this.#watching === 0 || !staleAfterGap(this.#lastOkAt, before)) return;
    this.#returning = true;
    // What is held was read before the link came back: its lines may stand, "nothing" may not, until the new read is in.
    this.#doubt();
    queueMicrotask(() => {
      this.#returning = false;
      if (this.#watching === 0) return;
      this.#behind = this.#loading;
      void this.#refresh.invalidate().catch(() => undefined);
    });
  }

  /** Something on this page changed a login: read again now, and settle when that answer is in. */
  async again(): Promise<void> {
    await this.#refresh.invalidate().catch(() => undefined);
  }

  /** The clock `times` is written on. */
  readonly clock = (): number => this.environment.now();

  /** What the list on screen says of its own age. */
  get times(): ListOnPage {
    return this.#times;
  }

  /**
   * The list is old: brings a new one, or throws when it could not be read. It JOINS a read that is out or about to start, so a panel
   * that looks in the same moment the store reads by itself (the computer is back, the tab is shown) costs no second request.
   */
  async fresh(): Promise<void> {
    // What the store begins in this same moment goes first.
    await Promise.resolve();
    await this.#refresh.request();
    if (this.#times.failedAt !== undefined) throw new Error('the logins could not be read');
  }

  #start(): void {
    const again = (): void => void this.#refresh.invalidate().catch(() => undefined);
    void this.#refresh.request().catch(() => undefined);
    const stops = [
      this.client.subscribe?.(LoginChanged, again),
      this.client.subscribe?.(LoginSignedIn, again),
      whenBackOnScreen(this.doc)(() => {
        if (!answeredNow(this.#lastOkAt, Date.now())) this.#doubt();
        again();
      }),
    ];
    this.#stops = stops.filter((stop): stop is () => void => stop !== undefined);
  }

  #stop(): void {
    for (const stop of this.#stops) stop();
    this.#stops = [];
    // Nobody listens from here on: whoever draws this list next waits for a fresh read before it may say "nothing".
    this.#doubt();
  }

  #doubt(): void {
    if (this.#read.kind === 'ready' && this.#read.checking !== true) this.#set({ ...this.#read, checking: true });
  }

  async #load(): Promise<void> {
    this.requests += 1;
    this.#loading = true;
    const leftAt = this.clock();
    try {
      const list = await readLogins(this.client);
      this.#lastOkAt = Date.now();
      this.#times = { readAt: leftAt };
      this.#set({ kind: 'ready', list, ...(this.#behind || this.#watching === 0 ? { checking: true } : {}) });
    } catch {
      this.#times = { ...this.#times, failedAt: this.clock() };
      if (this.#read.kind !== 'ready') this.#set({ kind: 'failed' });
      else this.#set({ kind: 'ready', list: this.#read.list, newestFailed: true });
    } finally {
      this.#loading = false;
      this.#behind = false;
    }
  }

  #set(next: HomeLoginsRead): void {
    this.#read = next;
    for (const listener of this.#listeners) listener();
  }
}

const SHARED = new WeakMap<object, HomeLogins>();

/** One machine's logins read, made once per client: both panels share it. */
export const homeLoginsOf = (client: HomeLoginsClient): HomeLogins => {
  const known = SHARED.get(client);
  if (known !== undefined) return known;
  const made = new HomeLogins(client);
  SHARED.set(client, made);
  return made;
};

/** The logins as the first page knows them; mounting this is what starts (and unmounting stops) the reading. */
export function useHomeLogins(client: HomeLoginsClient, store: HomeLogins = homeLoginsOf(client)): HomeLoginsRead {
  const [read, setRead] = useState<HomeLoginsRead>(store.snapshot());
  // The computer comes back: what failed, or is older than the gap, is read again (no timer, nothing on a normal opening).
  useComputerBack(before => store.back(before));
  useEffect(() => {
    const stopListening = store.subscribe(() => setRead(store.snapshot()));
    const release = store.watch();
    setRead(store.snapshot());
    return () => {
      stopListening();
      release();
    };
  }, [store]);
  return read;
}
