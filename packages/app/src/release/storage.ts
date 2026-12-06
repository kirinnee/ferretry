/**
 * THE RELEASE KEEPER'S BROWSER PORTS — IndexedDB for the signed releases the worker keeps, Cache
 * Storage for their files' bytes, and the site's own origin for fresh ones.
 *
 * Every one of them is UNTRUSTED storage: both stores belong to the origin, so any page on it can
 * write them. They therefore move bytes and nothing else, and the keeper re-checks everything it
 * reads back (`release-keeper.ts`).
 *
 * Each is a thin class over an INJECTED browser object (the pattern `store.tsx` uses for pairings),
 * so the worker entry only constructs them and a unit suite drives each one with a plain fake. None
 * of them ever talks to a daemon: every path they are given is a file of this site.
 */

import { databaseName } from '../storage/names.ts';
import type { KeeperState, ReleaseCaches, ReleaseNetwork, ReleaseStateStore } from './keeper.ts';

/** The worker's own database (`fy-app`, §9.4). Separate from every plugin's database on purpose. */
const RELEASE_DATABASE = databaseName('app');
const RELEASE_OBJECT_STORE = 'state';
const RELEASE_STATE_KEY = 'keeper';

const requestResult = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });

const transactionComplete = (transaction: IDBTransaction): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'));
  });

/**
 * The keeper's one record. A single `put` in a single transaction is what makes a release swap
 * atomic: either the new active release AND everything that goes with it are stored, or neither is.
 * `load` answers whatever the record holds, unshaped: deciding what it is worth is the keeper's job.
 */
export class IndexedDbReleaseState implements ReleaseStateStore {
  readonly #database: Promise<IDBDatabase>;

  constructor(factory: IDBFactory, databaseName = RELEASE_DATABASE) {
    this.#database = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(databaseName, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(RELEASE_OBJECT_STORE)) {
          request.result.createObjectStore(RELEASE_OBJECT_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('could not open the release database'));
      request.onblocked = () => reject(new Error('the release database upgrade is blocked'));
    });
  }

  async load(): Promise<unknown> {
    const database = await this.#database;
    const transaction = database.transaction(RELEASE_OBJECT_STORE, 'readonly');
    return await requestResult<unknown>(transaction.objectStore(RELEASE_OBJECT_STORE).get(RELEASE_STATE_KEY));
  }

  async save(state: KeeperState): Promise<void> {
    const database = await this.#database;
    const transaction = database.transaction(RELEASE_OBJECT_STORE, 'readwrite');
    transaction.objectStore(RELEASE_OBJECT_STORE).put(state, RELEASE_STATE_KEY);
    await transactionComplete(transaction);
  }
}

/** The subset of `CacheStorage` this needs. */
export interface CacheStorageLike {
  open(cacheName: string): Promise<{
    put(request: string, response: Response): Promise<void>;
    match(request: string): Promise<Response | undefined>;
  }>;
  keys(): Promise<string[]>;
  delete(cacheName: string): Promise<boolean>;
}

/**
 * Bytes, keyed by site path. The key is a plain `/path` rather than a full URL so a cache entry can
 * only ever answer for this origin. No header is stored: a stored header would be one more thing a
 * page could rewrite, and the worker never serves one (`release-headers.ts`).
 */
export class CacheStorageReleaseCaches implements ReleaseCaches {
  constructor(private readonly storage: CacheStorageLike) {}

  async put(cacheName: string, path: string, bytes: Uint8Array): Promise<void> {
    await (await this.storage.open(cacheName)).put(`/${path}`, new Response(bytes as Uint8Array<ArrayBuffer>));
  }

  async get(cacheName: string, path: string): Promise<Uint8Array | null> {
    const response = await (await this.storage.open(cacheName)).match(`/${path}`);
    return response === undefined ? null : new Uint8Array(await response.arrayBuffer());
  }

  names(): Promise<readonly string[]> {
    return this.storage.keys();
  }

  async remove(cacheName: string): Promise<void> {
    await this.storage.delete(cacheName);
  }
}

/**
 * The longest one release request may take. The check runs behind the page load, so a long limit costs nobody a wait; it
 * exists so a request that a dead link stalled (it neither answers nor fails) cannot pin the check for ever. Generous on
 * purpose: a large chunk over a 64 kbps link needs minutes.
 */
const RELEASE_REQUEST_DEADLINE_MS = 5 * 60_000;

/** The one network call the keeper needs, bound by the worker entry to its own `fetch`. */
export type ReleaseFetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Fresh bytes from this site. `no-store` so neither the browser's HTTP cache nor a stale edge copy
 * can answer for the deploy, and `same-origin` credentials because nothing here is a daemon.
 *
 * A REDIRECT IS FOLLOWED, BUT ONLY WITHIN THIS ORIGIN. Cloudflare Pages answers a request for an `index.html`
 * file with a redirect to its directory (`/app/index.html` → `/app/`, unless a rewrite such as `/app/*` answers first), and the bytes there are the file the list names — which is all that matters,
 * because the hash, not the address, is what is checked. A redirect that LEAVES the origin answers
 * "not fetched": a release is this site's files, never anybody else's.
 */
export class FetchReleaseNetwork implements ReleaseNetwork {
  constructor(
    private readonly fetcher: ReleaseFetch,
    private readonly origin: string,
    private readonly deadlineMs: number = RELEASE_REQUEST_DEADLINE_MS,
  ) {}

  /**
   * A BACKGROUND CHECK's request (it passes its `signal`) ends by `deadlineMs` at the latest, headers and body both,
   * and ends at once when `signal` aborts (the check has already failed). A request a PAGE waits on (no `signal`: a
   * served file, a deferred voice runtime of ~22 MB) has no absolute deadline, because a slow link that keeps
   * delivering must finish; it lives as long as the browser's own request does. Either way a failed request answers
   * "not fetched", the same as a dead link.
   */
  async get(path: string, signal?: AbortSignal): Promise<Uint8Array | null> {
    const bounded = new AbortController();
    const stop = (): void => bounded.abort();
    // Not `AbortSignal.any`: an iOS before 17.4 has none, and every release request would then fail "not fetched".
    const deadline = signal === undefined ? null : AbortSignal.timeout(this.deadlineMs);
    deadline?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted === true) stop();
    signal?.addEventListener('abort', stop, { once: true });
    try {
      const response = await this.fetcher(new URL(`/${path}`, this.origin).href, {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: bounded.signal,
      });
      if (!response.ok || new URL(response.url || this.origin).origin !== this.origin) return null;
      return new Uint8Array(await response.arrayBuffer());
    } catch {
      return null;
    } finally {
      deadline?.removeEventListener('abort', stop);
      signal?.removeEventListener('abort', stop);
    }
  }
}
