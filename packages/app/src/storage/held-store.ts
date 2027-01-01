/**
 * THE DEVICE'S HELD READS: one sealed store per paired daemon, so a screen can draw what the phone already has before
 * the daemon has said anything (`peekHeld`), and `heldRead` can then ask only "has it changed?".
 *
 * WHAT IS AT REST, AND WHAT IS NOT. Only reads a manifest route opts into with `keep: true` and {@link keepsRoute}
 * allows reach this store as held reads (a GET, not `noStore`, not under a secret-bearing prefix), and beside them, under names of their
 * own, the last answers a page shows at the press (`kept/kept-answers.ts`, by the rule in `kept/kept-rule.ts`). Each lives as ONE sealed row:
 * `{ etag, body }` as JSON under AES-GCM with this daemon's non-extractable key, additional data = daemon id + read key.
 * The route and its parameters are not in the clear: a row's id is a hash of them (the daemon id is: it is in the rows, the meta and the key row).
 *
 * ANY PAGE ON THIS ORIGIN CAN WRITE INDEXEDDB, SO A READ VERIFIES AND NEVER TRUSTS. A row of another format, naming
 * another daemon, that does not open under this daemon's key and this read's binding, or whose plaintext is not
 * `{ etag: string, body }`, is a miss AND is dropped; so is any row once the key row itself is not a non-extractable
 * AES-GCM key (a page replaced it): the daemon's rows and key are wiped and a fresh key is made. That stops a row
 * written WITHOUT the key. It does NOT stop a script on this origin: it can ask the stored key to seal a row of its own
 * and that row IS drawn (a declared GAP, the same as it can decrypt). A row that is replayed whole (an older copy of the
 * same read, under the same key) opens too: harmless because the live answer revalidates it by its etag and a stale
 * body is marked as such.
 *
 * THE LIFE OF A STORE. One instance per daemon id ({@link HeldStores}): the read key carries no daemon id, so a shared
 * instance would serve one machine's body to another. {@link DeviceHeldStore.wipe} deletes the daemon's rows and key
 * and starts a new GENERATION: a `put` whose `get` came before the wipe is refused, so a read in flight across an
 * unpair cannot write itself back. A 304 (the same etag and body again) is a metadata-only touch: the row is not
 * sealed again. A size cap (rows, bytes, bytes per entry) evicts the oldest-saved rows inside the writing transaction.
 */

import type { HeldEntry, HeldStore } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { bindingOf, newHeldKey, rowIdOf, seal, type Sealed, unseal } from './held-crypto.ts';
import { databaseName } from './names.ts';
import { RECORD_FORMAT } from './records.ts';

/** What one daemon's store may hold. A few open chats, boards and lists; past that the oldest-saved rows go first. */
export interface HeldCap {
  readonly maxRows: number;
  readonly maxBytes: number;
  /** The longest plaintext one read may seal; a larger answer is not held (and an older copy of it is dropped). */
  readonly maxEntryBytes: number;
}

const HELD_CAP: HeldCap = { maxRows: 256, maxBytes: 4 * 1024 * 1024, maxEntryBytes: 512 * 1024 };

/** One sealed read, as the database holds it. */
export interface HeldRow {
  readonly format: typeof RECORD_FORMAT;
  readonly daemonId: string;
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly data: ArrayBuffer;
}

/** What eviction and the stale mark read of a row without opening it. `savedAt` is display and ordering only. */
export interface HeldMeta {
  readonly id: string;
  readonly daemonId: string;
  readonly savedAt: number;
  readonly bytes: number;
}

/** The ids to evict so `metas` fits `cap`: oldest-saved first, never `keep` (the row just written). */
export function evictions(metas: readonly HeldMeta[], cap: HeldCap, keep: string): readonly string[] {
  let rows = metas.length;
  let bytes = metas.reduce((sum, meta) => sum + (Number.isFinite(meta.bytes) ? meta.bytes : 0), 0);
  const out: string[] = [];
  const oldest = metas.filter(meta => meta.id !== keep).sort((a, b) => a.savedAt - b.savedAt || (a.id < b.id ? -1 : 1));
  for (const meta of oldest) {
    if (rows <= cap.maxRows && bytes <= cap.maxBytes) break;
    out.push(meta.id);
    rows -= 1;
    bytes -= Number.isFinite(meta.bytes) ? meta.bytes : 0;
  }
  return out;
}

/** What the store needs of its storage: keys, rows and their metadata, all scoped by daemon. */
export interface HeldBacking {
  key(daemonId: string): Promise<CryptoKey | undefined>;
  /** Adds the key when the daemon has none; answers the one that stands (another tab may have won). */
  addKey(daemonId: string, key: CryptoKey): Promise<CryptoKey>;
  read(daemonId: string, id: string): Promise<{ readonly row: unknown; readonly meta: unknown } | undefined>;
  /** Writes the row and its metadata, then evicts to the cap, in one step. */
  write(daemonId: string, row: HeldRow, meta: HeldMeta, cap: HeldCap): Promise<void>;
  /** Moves a row's `savedAt` without touching its sealed bytes; `false` when there is no such row. */
  touch(daemonId: string, id: string, savedAt: number): Promise<boolean>;
  drop(daemonId: string, id: string): Promise<void>;
  /** Deletes the daemon's rows, metadata and key; the database itself when that was the last key. */
  wipe(daemonId: string): Promise<void>;
}

const DATABASE = databaseName('held');
const KEY_STORE = 'keys';
const ROW_STORE = 'rows';
const META_STORE = 'meta';
const BY_DAEMON = 'daemon';

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });

const completes = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'));
  });

/** Deletes every record of one index that names `daemonId`. Run inside a transaction the caller completes. */
function deleteByDaemon(store: IDBObjectStore, daemonId: string): void {
  const request = store.index(BY_DAEMON).openCursor(IDBKeyRange.only(daemonId));
  request.onsuccess = () => {
    const cursor = request.result;
    if (cursor === null) return;
    cursor.delete();
    cursor.continue();
  };
}

/**
 * The browser's backing. Operations that WRITE run one after another (`#serial`), so a write that was asked for before
 * a wipe is finished before the wipe starts, and nothing it wrote can outlive it.
 */
export class IndexedDbHeldBacking implements HeldBacking {
  readonly #factory: IDBFactory;
  readonly #name: string;
  #database: Promise<IDBDatabase> | null = null;
  #chain: Promise<unknown> = Promise.resolve();

  /** `name` is the database: the read cache's by default; the device's drafts keep their own (`held-drafts.ts`). */
  constructor(factory: IDBFactory, name: string = DATABASE) {
    this.#name = name;
    this.#factory = factory;
  }

  #open(): Promise<IDBDatabase> {
    if (this.#database !== null) return this.#database;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.#factory.open(this.#name, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        const names = database.objectStoreNames;
        if (!names.contains(KEY_STORE)) database.createObjectStore(KEY_STORE);
        if (!names.contains(ROW_STORE))
          database.createObjectStore(ROW_STORE).createIndex(BY_DAEMON, 'daemonId', { unique: false });
        if (!names.contains(META_STORE))
          database
            .createObjectStore(META_STORE, { keyPath: 'id' })
            .createIndex(BY_DAEMON, 'daemonId', { unique: false });
      };
      request.onsuccess = () => {
        // Another tab deleting or upgrading the database closes this handle rather than blocking it.
        request.result.onversionchange = () => {
          request.result.close();
          if (this.#database === opening) this.#database = null;
        };
        resolve(request.result);
      };
      request.onerror = () => reject(request.error ?? new Error('could not open the held store'));
      request.onblocked = () => reject(new Error('the held store upgrade is blocked'));
    });
    this.#database = opening;
    opening.catch(() => {
      if (this.#database === opening) this.#database = null;
    });
    return opening;
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#chain.then(work, work);
    this.#chain = next.catch(() => undefined);
    return next;
  }

  /** In line with the writes: a key read asked for after a wipe never sees the key the wipe is deleting. */
  key(daemonId: string): Promise<CryptoKey | undefined> {
    return this.#serial(async () => {
      const transaction = (await this.#open()).transaction(KEY_STORE, 'readonly');
      return (await done(transaction.objectStore(KEY_STORE).get(daemonId))) as CryptoKey | undefined;
    });
  }

  addKey(daemonId: string, key: CryptoKey): Promise<CryptoKey> {
    return this.#serial(async () => {
      const transaction = (await this.#open()).transaction(KEY_STORE, 'readwrite');
      const store = transaction.objectStore(KEY_STORE);
      const standing = (await done(store.get(daemonId))) as CryptoKey | undefined;
      if (standing !== undefined) return standing;
      store.put(key, daemonId);
      await completes(transaction);
      return key;
    });
  }

  async read(_daemonId: string, id: string) {
    const transaction = (await this.#open()).transaction([ROW_STORE, META_STORE], 'readonly');
    const [row, meta] = await Promise.all([
      done(transaction.objectStore(ROW_STORE).get(id)),
      done(transaction.objectStore(META_STORE).get(id)),
    ]);
    return row === undefined ? undefined : { row, meta };
  }

  write(daemonId: string, row: HeldRow, meta: HeldMeta, cap: HeldCap): Promise<void> {
    return this.#serial(async () => {
      const transaction = (await this.#open()).transaction([ROW_STORE, META_STORE], 'readwrite');
      const rows = transaction.objectStore(ROW_STORE);
      const metas = transaction.objectStore(META_STORE);
      rows.put(row, meta.id);
      metas.put(meta);
      const all = metas.index(BY_DAEMON).getAll(IDBKeyRange.only(daemonId));
      all.onsuccess = () => {
        for (const id of evictions(all.result as readonly HeldMeta[], cap, meta.id)) {
          rows.delete(id);
          metas.delete(id);
        }
      };
      await completes(transaction);
    });
  }

  touch(_daemonId: string, id: string, savedAt: number): Promise<boolean> {
    return this.#serial(async () => {
      const transaction = (await this.#open()).transaction(META_STORE, 'readwrite');
      const metas = transaction.objectStore(META_STORE);
      const held = (await done(metas.get(id))) as HeldMeta | undefined;
      if (held !== undefined) metas.put({ ...held, savedAt });
      await completes(transaction);
      return held !== undefined;
    });
  }

  drop(_daemonId: string, id: string): Promise<void> {
    return this.#serial(async () => {
      const transaction = (await this.#open()).transaction([ROW_STORE, META_STORE], 'readwrite');
      transaction.objectStore(ROW_STORE).delete(id);
      transaction.objectStore(META_STORE).delete(id);
      await completes(transaction);
    });
  }

  wipe(daemonId: string): Promise<void> {
    return this.#serial(async () => {
      const database = await this.#open();
      const transaction = database.transaction([KEY_STORE, ROW_STORE, META_STORE], 'readwrite');
      deleteByDaemon(transaction.objectStore(ROW_STORE), daemonId);
      deleteByDaemon(transaction.objectStore(META_STORE), daemonId);
      transaction.objectStore(KEY_STORE).delete(daemonId);
      await completes(transaction);
      const left = database.transaction(KEY_STORE, 'readonly');
      if ((await done(left.objectStore(KEY_STORE).count())) > 0) return;
      // The last daemon is gone: the database goes with it (and any row a page wrote under a name nobody holds a key for).
      database.close();
      this.#database = null;
      await new Promise<void>(resolve => {
        const request = this.#factory.deleteDatabase(this.#name);
        request.onsuccess = () => resolve();
        request.onerror = () => resolve();
        request.onblocked = () => resolve();
      });
    });
  }
}

/** The browser's backing, or `null` where IndexedDB is missing or merely reading it throws. */
const browserHeldBacking = (source: { readonly indexedDB?: unknown } = globalThis): HeldBacking | null => {
  try {
    const factory = source.indexedDB as IDBFactory | undefined;
    return factory && typeof factory.open === 'function' ? new IndexedDbHeldBacking(factory) : null;
  } catch {
    return null;
  }
};

/** What a row opens to. */
const Held = z.object({ etag: z.string(), body: z.unknown() });

const Meta = z.object({ savedAt: z.number().finite().nonnegative() });

/** How many reads one store remembers having been asked, to pair each `put` with the generation its `get` saw. */
const READS_REMEMBERED = 512;

interface Read {
  readonly generation: number;
  /** What the read answered, so a `put` of the very same etag and body is known to be a 304. */
  readonly answered?: HeldEntry;
}

/**
 * What a store of another shape (the sync cache) takes of one daemon's seal: the SAME key, binding, generation and wipe as
 * the held reads, so there is one crypto path and one place a wipe starts. `readKey` names the row the way a held read's key
 * does (it is bound with the daemon id into the additional data).
 */
export interface HeldVault {
  readonly daemonId: string;
  /** Moves at every wipe: work that began under an older value began under a standing the device has since left. */
  readonly generation: number;
  /** One sealed row, or `undefined` when a wipe won while it was being sealed (or the key was not ours, which wipes). */
  seal(readKey: string, plain: string): Promise<HeldRow | undefined>;
  /** The words a stored row opens to, or `undefined` for a row that is not exactly what this vault sealed for `readKey`. */
  open(readKey: string, row: unknown): Promise<string | undefined>;
  /** Told when this daemon's held store is wiped (a standing moved, a refusal, an unpair): the sync cache and store go too. */
  onWipe(listener: () => void | Promise<void>): () => void;
}

/** A wipe began while a key was being made: the write that wanted it is over. */
class WipedError extends Error {}

/** The key row holds something this device did not make: another page replaced it. */
class UntrustedKeyError extends Error {}

/**
 * Whether a stored key is the kind this store makes ({@link newHeldKey}): a real, NON-extractable AES-GCM key that can
 * encrypt and decrypt. Any page on the origin can write the key row, so a key it wrote (extractable, so the page holds
 * its bytes) must never seal or open anything.
 */
const isOurKind = (key: unknown): key is CryptoKey =>
  typeof CryptoKey !== 'undefined' &&
  key instanceof CryptoKey &&
  key.extractable === false &&
  key.algorithm.name === 'AES-GCM' &&
  key.usages.includes('encrypt') &&
  key.usages.includes('decrypt');

/** One daemon's {@link HeldStore}: verifies on read, seals on write, wipes whole. */
export class DeviceHeldStore implements HeldStore, HeldVault {
  readonly #daemonId: string;
  readonly #backing: HeldBacking;
  readonly #now: () => number;
  readonly #cap: HeldCap;
  readonly #crypto: Crypto;
  #generation = 0;
  #sealKey: Promise<CryptoKey> | undefined;
  readonly #reads = new Map<string, Read>();
  readonly #wipeListeners = new Set<() => void | Promise<void>>();

  constructor(
    daemonId: string,
    backing: HeldBacking,
    options: { readonly now: () => number; readonly cap?: HeldCap; readonly crypto?: Crypto },
  ) {
    this.#daemonId = daemonId;
    this.#backing = backing;
    this.#now = options.now;
    this.#cap = options.cap ?? HELD_CAP;
    this.#crypto = options.crypto ?? globalThis.crypto;
  }

  #remember(key: string, read: Read): void {
    this.#reads.delete(key);
    this.#reads.set(key, read);
    for (const oldest of this.#reads.keys()) {
      if (this.#reads.size <= READS_REMEMBERED) break;
      this.#reads.delete(oldest);
    }
  }

  #key(): Promise<CryptoKey> {
    if (this.#sealKey === undefined) {
      const generation = this.#generation;
      const making = (async () => {
        const standing = await this.#backing.key(this.#daemonId);
        if (standing !== undefined) {
          if (!isOurKind(standing)) throw new UntrustedKeyError();
          return standing;
        }
        const fresh = await newHeldKey(this.#crypto.subtle);
        // A wipe while the key was being made has won: a key added now would outlive it.
        if (generation !== this.#generation) throw new WipedError();
        const added = await this.#backing.addKey(this.#daemonId, fresh);
        if (!isOurKind(added)) throw new UntrustedKeyError();
        return added;
      })();
      this.#sealKey = making;
      making.catch(() => {
        if (this.#sealKey === making && generation === this.#generation) this.#sealKey = undefined;
      });
    }
    return this.#sealKey;
  }

  async get(key: string): Promise<HeldEntry | undefined> {
    const generation = this.#generation;
    this.#remember(key, { generation });
    const binding = bindingOf(this.#daemonId, key);
    const id = await rowIdOf(binding, this.#crypto);
    const sealKey = await this.#backing.key(this.#daemonId);
    if (sealKey === undefined) return undefined;
    if (!isOurKind(sealKey)) {
      // A page replaced the key: nothing under it can be trusted, so the daemon's rows and key all go.
      await this.wipe();
      return undefined;
    }
    const stored = await this.#backing.read(this.#daemonId, id);
    if (stored === undefined || generation !== this.#generation) return undefined;
    const entry = await this.#verified(stored, sealKey, binding);
    if (generation !== this.#generation) return undefined;
    if (entry === undefined) {
      await this.#backing.drop(this.#daemonId, id);
      return undefined;
    }
    this.#remember(key, { generation, answered: entry });
    return entry;
  }

  /** The held read a stored row opens to, or `undefined` for a row that is not exactly what this store wrote. */
  async #verified(
    stored: { readonly row: unknown; readonly meta: unknown },
    sealKey: CryptoKey,
    binding: string,
  ): Promise<HeldEntry | undefined> {
    const text = await this.#unsealRow(stored.row, sealKey, binding);
    if (text === undefined) return undefined;
    let parsed: z.infer<typeof Held>;
    try {
      const result = Held.safeParse(JSON.parse(text));
      if (!result.success) return undefined;
      parsed = result.data;
    } catch {
      return undefined;
    }
    const meta = Meta.safeParse(stored.meta);
    // A date in the future would hide how old the body is for good: it reads as "just now" at most.
    const savedAt = meta.success ? Math.min(meta.data.savedAt, this.#now()) : this.#now();
    return { etag: parsed.etag, body: parsed.body, savedAt };
  }

  /** The words a row opens to under this daemon's key and `binding`, or `undefined` for a row that is not exactly ours. */
  async #unsealRow(rowValue: unknown, sealKey: CryptoKey, binding: string): Promise<string | undefined> {
    const row = rowValue as Partial<HeldRow> | null;
    if (
      typeof row !== 'object' ||
      row === null ||
      row.format !== RECORD_FORMAT ||
      row.daemonId !== this.#daemonId ||
      !(row.iv instanceof Uint8Array) ||
      row.iv.byteLength !== 12 ||
      !(row.data instanceof ArrayBuffer)
    )
      return undefined;
    const sealed: Sealed = { iv: row.iv, data: row.data };
    return (await unseal(sealKey, sealed, binding, this.#crypto)) ?? undefined;
  }

  get daemonId(): string {
    return this.#daemonId;
  }

  get generation(): number {
    return this.#generation;
  }

  async seal(readKey: string, plain: string): Promise<HeldRow | undefined> {
    const generation = this.#generation;
    let sealed: Sealed;
    try {
      sealed = await seal(await this.#key(), plain, bindingOf(this.#daemonId, readKey), this.#crypto);
    } catch (error) {
      if (error instanceof WipedError) return undefined;
      if (error instanceof UntrustedKeyError) {
        // A page replaced the key: nothing is sealed, the daemon's rows and key go, the next save starts afresh.
        await this.wipe();
        return undefined;
      }
      throw error;
    }
    // The last look: a wipe that began while this was sealing has won.
    if (generation !== this.#generation) return undefined;
    return { format: RECORD_FORMAT, daemonId: this.#daemonId, iv: sealed.iv, data: sealed.data };
  }

  async open(readKey: string, row: unknown): Promise<string | undefined> {
    const generation = this.#generation;
    const sealKey = await this.#backing.key(this.#daemonId);
    if (sealKey === undefined) return undefined;
    if (!isOurKind(sealKey)) {
      // A page replaced the key: nothing under it can be trusted, so the daemon's rows and key all go.
      await this.wipe();
      return undefined;
    }
    const text = await this.#unsealRow(row, sealKey, bindingOf(this.#daemonId, readKey));
    return generation === this.#generation ? text : undefined;
  }

  onWipe(listener: () => void | Promise<void>): () => void {
    this.#wipeListeners.add(listener);
    return () => this.#wipeListeners.delete(listener);
  }

  async put(key: string, held: { readonly etag: string; readonly body: unknown }): Promise<void> {
    const read = this.#reads.get(key);
    this.#reads.delete(key);
    // No `get` before it, or one from before a wipe: this answer began under a standing the device has since left.
    if (read === undefined || read.generation !== this.#generation) return;
    const generation = this.#generation;
    const binding = bindingOf(this.#daemonId, key);
    const id = await rowIdOf(binding, this.#crypto);
    if (generation !== this.#generation) return;
    if (read.answered !== undefined && read.answered.etag === held.etag && read.answered.body === held.body) {
      // A 304: the daemon says the held body is still current. Only the moment moves; nothing is sealed again.
      if (generation === this.#generation && (await this.#backing.touch(this.#daemonId, id, this.#now()))) return;
    }
    const plain = JSON.stringify({ etag: held.etag, body: held.body });
    if (plain === undefined || new TextEncoder().encode(plain).byteLength > this.#cap.maxEntryBytes) {
      // Too large to hold: the older copy of this read would now be a wrong answer, so it goes.
      if (generation === this.#generation) await this.#backing.drop(this.#daemonId, id);
      return;
    }
    const sealed = await this.seal(key, plain);
    // The last look before the write: a wipe that began while this was sealing has won.
    if (sealed === undefined || generation !== this.#generation) return;
    await this.#backing.write(
      this.#daemonId,
      sealed,
      { id, daemonId: this.#daemonId, savedAt: this.#now(), bytes: sealed.data.byteLength },
      this.#cap,
    );
  }

  async drop(key: string): Promise<void> {
    this.#reads.delete(key);
    await this.#backing.drop(this.#daemonId, await rowIdOf(bindingOf(this.#daemonId, key), this.#crypto));
  }

  /** Forgets everything this daemon left on the device, and refuses every `put` whose `get` came before this call. */
  async wipe(): Promise<void> {
    this.#generation += 1;
    this.#sealKey = undefined;
    this.#reads.clear();
    // Everyone who keeps this daemon's words elsewhere (the sync store and its cache) is told at once, before the rows go.
    const told = [...this.#wipeListeners].map(async listener => listener());
    await this.#backing.wipe(this.#daemonId);
    await Promise.allSettled(told);
  }
}

/** One {@link DeviceHeldStore} per daemon id: what the shell hands each daemon's client, and wipes on its own cues. */
export class HeldStores {
  readonly #backing: HeldBacking;
  readonly #now: () => number;
  readonly #cap: HeldCap | undefined;
  readonly #stores = new Map<string, DeviceHeldStore>();

  /** `cap`: what each daemon's store may hold; the read cache's own when absent (the drafts' store names its own, `held-drafts.ts`). */
  constructor(backing: HeldBacking, now: () => number, cap?: HeldCap) {
    this.#backing = backing;
    this.#now = now;
    this.#cap = cap;
  }

  for(daemonId: string): DeviceHeldStore {
    let store = this.#stores.get(daemonId);
    if (store === undefined) {
      store = new DeviceHeldStore(daemonId, this.#backing, {
        now: this.#now,
        ...(this.#cap === undefined ? {} : { cap: this.#cap }),
      });
      this.#stores.set(daemonId, store);
    }
    return store;
  }

  /** The daemon is gone (unpaired, replaced): everything held is deleted, and a later pairing starts a new store. */
  async forget(daemonId: string): Promise<void> {
    const store = this.for(daemonId);
    this.#stores.delete(daemonId);
    await store.wipe();
  }
}

/** The browser's per-daemon stores on `now` (the app's own clock), or `null` where there is no IndexedDB. */
export function browserHeldStores(source: { readonly indexedDB?: unknown }, now: () => number): HeldStores | null {
  const backing = browserHeldBacking(source);
  return backing === null ? null : new HeldStores(backing, now);
}
