/**
 * THE DEVICE'S HELD DRAFTS: text a person typed into a file and has not saved, kept on this device so iOS killing the app
 * does not take it (docs/security/held-drafts.md).
 *
 * It is NOT a second store. It is the held store's own seal ({@link DeviceHeldStore}: AES-GCM under a non-extractable
 * per-daemon key, a verifying read, a generation that refuses a write begun before a wipe, one wipe that deletes rows and
 * key) over a database of its own (`fy-drafts`) with two differences, both on purpose:
 *
 *  - **No eviction.** The read cache drops its oldest rows past a cap; a draft is somebody's work, so nothing here is ever
 *    dropped to make room. A draft that does not fit is REFUSED and the caller says so ({@link DraftDoor.keep} answers
 *    `false`): per ferret {@link MAX_DRAFTS_PER_FERRET} files, {@link MAX_DRAFT_BYTES} each.
 *  - **Its own key, and its own wipe cues.** The read cache is wiped whenever a plugin's standing on the machine changes,
 *    and a locked device (a refused plugin list) is such a change. A locked device is not a reason to lose typed text, so
 *    drafts live under a key of their own and the shell wipes them only on what ends the pairing: unpair, forget, pair
 *    again, a `4403` and a different daemon at the address (`shell/runtime.ts`: `#drop`, `#refuse`).
 *
 * WHAT A ROW IS. One sealed row per file, `{ ferretId, path, baseVersion, baseText, text, at }`. The row's name is a hash of
 * (daemon, ferret, path), so neither is in the clear; the ferret and the path are inside the seal too and must match the
 * row asked for, so a row copied onto another file's name opens as absent. A second sealed row per ferret lists its paths:
 * the ferret's Files view needs to ask "which files hold a draft?" and no row's name says. Any page on this origin can write
 * IndexedDB, so a row that does not open, names another daemon or says another file inside is absent (and dropped).
 *
 * ONE DOOR PER DAEMON ({@link DraftDoor}): keep, read, list and delete the drafts of one ferret's files. Everything it does
 * runs one operation after another in the order asked, so a keep still sealing when a delete is asked for lands BEFORE it
 * and the row is gone, never back.
 */

import { z } from 'zod';
import {
  type HeldBacking,
  type HeldCap,
  type DeviceHeldStore,
  HeldStores,
  IndexedDbHeldBacking,
} from './held-store.ts';
import { databaseName } from './names.ts';

/** What one file's draft holds. `at` is when it was last typed (epoch ms). */
export interface DraftRow {
  /** The version of the file the draft was made from. */
  readonly baseVersion: string;
  /** The text the file had at `baseVersion`. */
  readonly baseText: string;
  /** What the person typed. */
  readonly text: string;
  readonly at: number;
}

/** The most one draft may seal (its two texts and the words around them); a larger one is refused, never cut. */
export const MAX_DRAFT_BYTES = 1024 * 1024;

/** How many files of one ferret may hold a draft; a further one is refused, never an older one dropped. */
export const MAX_DRAFTS_PER_FERRET = 50;

/**
 * What a ferret's Files view and an opened file read of the drafts. Never throws: a store that fails answers as an absent
 * row and a refused keep.
 */
export interface DraftDoor {
  /** Keeps `row` for this file. `false`: it could not be kept (too large, too many, storage refused or absent). */
  keep(ferretId: string, path: string, row: DraftRow): Promise<boolean>;
  /** The draft of this file, or `undefined` for none, a row that does not verify, or a store that cannot be read. */
  read(ferretId: string, path: string): Promise<DraftRow | undefined>;
  /** The files of this ferret that may hold a draft (each is read, and verified, before anything of it is shown). */
  paths(ferretId: string): Promise<readonly string[]>;
  /** Deletes the draft of this file. */
  delete(ferretId: string, path: string): Promise<void>;
}

/** The door of a device that cannot keep anything (no IndexedDB): every keep is refused, so the page says so. */
export const UNAVAILABLE_DRAFT_DOOR: DraftDoor = {
  keep: async () => false,
  read: async () => undefined,
  paths: async () => [],
  delete: async () => undefined,
};

/** One value for every row's `etag`: the held store's body wants one, a draft has no use for it. */
const ETAG = 'draft';

const Row = z.strictObject({
  ferretId: z.string(),
  path: z.string(),
  baseVersion: z.string(),
  baseText: z.string(),
  text: z.string(),
  at: z.number().finite().nonnegative(),
});

const Index = z.strictObject({ ferretId: z.string(), paths: z.array(z.string()).max(MAX_DRAFTS_PER_FERRET) });

/** Nothing here is ever evicted: the caps above are the door's own and refuse. */
const NEVER_EVICT: HeldCap = {
  maxRows: Number.MAX_SAFE_INTEGER,
  maxBytes: Number.MAX_SAFE_INTEGER,
  maxEntryBytes: MAX_DRAFT_BYTES + 4096,
};

const rowKey = (ferretId: string, path: string): string => `draft\u0000${ferretId}\u0000${path}`;
const indexKey = (ferretId: string): string => `draft-index\u0000${ferretId}`;

const sizeOf = (plain: string): number => new TextEncoder().encode(plain).byteLength;

/** The door over one daemon's sealed store. `alive` is false once the shell has dropped that store (unpair, forget): then it does nothing. */
const doorOver = (store: DeviceHeldStore, alive: () => boolean): DraftDoor => {
  let chain: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(fallback: T, work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work, work).catch((): T => fallback);
    chain = next;
    return next;
  };

  const readIndex = async (ferretId: string): Promise<readonly string[]> => {
    const held = await store.get(indexKey(ferretId));
    const parsed = held === undefined ? undefined : Index.safeParse(held.body);
    return parsed?.success === true && parsed.data.ferretId === ferretId ? parsed.data.paths : [];
  };
  const writeIndex = async (ferretId: string, paths: readonly string[]): Promise<void> => {
    const key = indexKey(ferretId);
    await store.get(key);
    if (paths.length === 0) await store.drop(key);
    else await store.put(key, { etag: ETAG, body: { ferretId, paths } });
  };
  const removeRow = async (ferretId: string, path: string): Promise<void> => {
    await store.drop(rowKey(ferretId, path));
    const paths = await readIndex(ferretId);
    if (paths.includes(path))
      await writeIndex(
        ferretId,
        paths.filter(held => held !== path),
      );
  };

  return {
    keep: (ferretId, path, row) =>
      inOrder(false, async () => {
        if (!alive()) return false;
        const body = { ferretId, path, ...row };
        // The older copy of this file's draft would now be a wrong answer: a draft that cannot be kept replaces nothing and removes it.
        if (sizeOf(JSON.stringify(body)) > MAX_DRAFT_BYTES) {
          await removeRow(ferretId, path);
          return false;
        }
        const paths = await readIndex(ferretId);
        if (!paths.includes(path)) {
          if (paths.length >= MAX_DRAFTS_PER_FERRET) return false;
          // The index first: an entry without a row is a miss, a row nobody lists could never be offered.
          await writeIndex(ferretId, [...paths, path]);
        }
        const key = rowKey(ferretId, path);
        await store.get(key);
        await store.put(key, { etag: ETAG, body });
        return true;
      }),
    read: (ferretId, path) =>
      inOrder<DraftRow | undefined>(undefined, async () => {
        if (!alive()) return undefined;
        const key = rowKey(ferretId, path);
        const held = await store.get(key);
        if (held === undefined) {
          // Nothing opens under this name (never written, or a row that did not verify and was dropped): the list forgets it too.
          const paths = await readIndex(ferretId);
          if (paths.includes(path))
            await writeIndex(
              ferretId,
              paths.filter(listed => listed !== path),
            );
          return undefined;
        }
        const parsed = Row.safeParse(held.body);
        if (!parsed.success || parsed.data.ferretId !== ferretId || parsed.data.path !== path) {
          // Sealed by this store's key and still not what was asked for: a row copied from another file's name.
          await store.drop(key);
          return undefined;
        }
        const { baseVersion, baseText, text, at } = parsed.data;
        return { baseVersion, baseText, text, at: Math.min(at, Date.now()) };
      }),
    paths: ferretId => inOrder<readonly string[]>([], async () => (alive() ? readIndex(ferretId) : [])),
    delete: (ferretId, path) =>
      inOrder<void>(undefined, async () => {
        if (alive()) await removeRow(ferretId, path);
      }),
  };
};

/** One daemon's draft store per paired daemon: what the shell hands each daemon's clients, and wipes on the pairing's ends. */
export class DraftStores {
  readonly #stores: HeldStores;

  constructor(backing: HeldBacking, now: () => number) {
    this.#stores = new HeldStores(backing, now, NEVER_EVICT);
  }

  /** The door of this daemon's drafts, bound to the store that stands NOW: once the daemon is forgotten, a door made before does nothing. */
  door(daemonId: string): DraftDoor {
    const store = this.#stores.for(daemonId);
    return doorOver(store, () => this.#stores.for(daemonId) === store);
  }

  /** The daemon's pairing ended: every draft and the key are deleted, and a door made before this does nothing more. */
  async forget(daemonId: string): Promise<void> {
    await this.#stores.forget(daemonId);
  }
}

/** The browser's draft stores, or `null` where IndexedDB is missing or merely reading it throws. */
export function browserDraftStores(source: { readonly indexedDB?: unknown }, now: () => number): DraftStores | null {
  try {
    const factory = source.indexedDB as IDBFactory | undefined;
    if (!factory || typeof factory.open !== 'function') return null;
    return new DraftStores(new IndexedDbHeldBacking(factory, databaseName('drafts')), now);
  } catch {
    return null;
  }
}

const doors = new WeakMap<object, DraftDoor>();

/** The shell records the door of each package client it makes (as it records its daemon: `connect/daemon-of.ts`). */
export function noteClientDrafts(client: object, door: DraftDoor): void {
  doors.set(client, door);
}

/** The door of the drafts of the daemon a half's client talks to, or `undefined` for a client the shell did not make. */
export function draftDoorOfClient(client: object): DraftDoor | undefined {
  return doors.get(client);
}
