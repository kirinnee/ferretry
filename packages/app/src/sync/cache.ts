import type { SyncVersion } from '@ferretry/kernel/contract';
import type { JsonValue } from '@ferretry/std';
import { z } from 'zod';
import { bindingOf, rowIdOf } from '../storage/held-crypto.ts';
import type { HeldVault } from '../storage/held-store.ts';
import { databaseName } from '../storage/names.ts';
import { RECORD_FORMAT } from '../storage/records.ts';
import { MAX_HELD_BYTES, MAX_HELD_ROWS, MAX_ROW_BYTES } from './limits.ts';

/**
 * What a device keeps of one object between visits: the value, the version it is at, whether it is the whole state and
 * which records are known missing — ONE row, written and read together, so a resume point is never newer than the value it
 * stands for and a partial page is never drawn as complete after a reload (relay protocol §14).
 */
export interface HeldObject {
  readonly id: string;
  readonly version: SyncVersion;
  readonly value: JsonValue | undefined;
  /** When this copy was last known to be current (epoch ms): the "as of" of a screen drawn before the daemon answers. */
  readonly asOf: number;
  /** The page is not the whole state: older state exists and is read by a request. */
  readonly more: boolean;
  /** Records the source says are missing (their reasons, newest last). */
  readonly gaps: readonly string[];
  /** When this object was last followed or changed (epoch ms): what "least recently used" reads. */
  readonly usedAt: number;
  /**
   * The daemon said, in answer to the version this device held, that the state is now at an EARLIER version (it is ahead
   * of the head) or another epoch. The reset may replace only THIS version inside the transaction, including when
   * coalesced with a change. A later write from another tab always wins over that delayed rollback.
   */
  readonly rollbackFrom?: SyncVersion;
}

/** The cache, as the store needs it. Every call is for ONE daemon: a machine's objects never reach another's screen. */
export interface SyncCache {
  /** Everything held for this daemon. A row that does not open and read back whole is left out, never repaired. */
  load(daemonId: string): Promise<readonly HeldObject[]>;
  /**
   * One transaction: every row in `rows` is written (unless the row already held is newer: see {@link supersedes}), the
   * `drop` rows are deleted, and the cache is brought under its bounds, all together. `keep` names the objects being
   * followed: bounds never evict one.
   */
  commit(
    daemonId: string,
    rows: readonly HeldObject[],
    drop: readonly string[],
    keep?: ReadonlySet<string>,
  ): Promise<void>;
  /** Forget a daemon (an unpair, a refusal, a standing that moved). */
  wipe(daemonId: string): Promise<void>;
}

/** `(epoch, seq)` order: a later epoch is later whatever its seq. */
export const olderThan = (a: SyncVersion, b: SyncVersion): boolean =>
  a.epoch < b.epoch || (a.epoch === b.epoch && a.seq < b.seq);

/**
 * Whether `incoming` may replace the row `held` stands for: it is the same or a later version, or the daemon said
 * explicitly that it rolled back from exactly the version still held. The compare is INSIDE the cache's transaction, so a delayed write from another tab
 * can never leave an older view than the one already held.
 */
export function supersedes(
  incoming: { version: SyncVersion; rollbackFrom?: SyncVersion },
  held: SyncVersion | undefined,
): boolean {
  return (
    held === undefined ||
    !olderThan(incoming.version, held) ||
    (incoming.rollbackFrom?.epoch === held.epoch && incoming.rollbackFrom.seq === held.seq)
  );
}

/** What eviction reads of a row without opening it. */
export interface RowMeta {
  readonly key: string;
  readonly bytes: number;
  readonly usedAt: number;
}

/** The keys to evict so `metas` fits the bounds: least recently used first, never a key in `keep`. */
export function evictedRows(metas: readonly RowMeta[], keep: ReadonlySet<string>): readonly string[] {
  let rows = metas.length;
  let bytes = metas.reduce((sum, meta) => sum + meta.bytes, 0);
  const out: string[] = [];
  const idle = metas
    .filter(meta => !keep.has(meta.key))
    .sort((a, b) => a.usedAt - b.usedAt || (a.key < b.key ? -1 : 1));
  for (const meta of idle) {
    if (rows <= MAX_HELD_ROWS && bytes <= MAX_HELD_BYTES) break;
    out.push(meta.key);
    rows -= 1;
    bytes -= meta.bytes;
  }
  return out;
}

const sizeOf = (row: HeldObject): number => new TextEncoder().encode(JSON.stringify(row)).byteLength;

/** An in-memory cache: a browser that refuses IndexedDB, and the tests of everything above it. */
export class MemorySyncCache implements SyncCache {
  readonly #rows = new Map<string, Map<string, HeldObject>>();

  async load(daemonId: string): Promise<readonly HeldObject[]> {
    return [...(this.#rows.get(daemonId)?.values() ?? [])];
  }

  async commit(
    daemonId: string,
    rows: readonly HeldObject[],
    drop: readonly string[],
    keep: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    const held = this.#rows.get(daemonId) ?? new Map<string, HeldObject>();
    for (const id of drop) held.delete(id);
    for (const row of rows) {
      if (sizeOf(row) > MAX_ROW_BYTES) held.delete(row.id);
      else if (supersedes(row, held.get(row.id)?.version)) {
        // Rollback authority belongs to this transaction, never to a copy loaded by another tab.
        const { rollbackFrom: _rollbackFrom, ...copy } = row;
        held.set(row.id, copy);
      }
    }
    const metas = [...held.values()].map(row => ({ key: row.id, bytes: sizeOf(row), usedAt: row.usedAt }));
    for (const key of evictedRows(metas, keep)) held.delete(key);
    this.#rows.set(daemonId, held);
  }

  async wipe(daemonId: string): Promise<void> {
    this.#rows.delete(daemonId);
  }
}

/** What the clear part of a stored row says: enough to compare versions and to evict, nothing a person wrote. */
const ClearSchema = z.strictObject({
  key: z.string(),
  format: z.literal(RECORD_FORMAT),
  daemonId: z.string(),
  epoch: z.number().int().min(0),
  seq: z.number().int().min(0),
  bytes: z.number().int().min(0),
  usedAt: z.number(),
  iv: z.instanceof(Uint8Array),
  data: z.instanceof(ArrayBuffer),
});

/** What a row opens to. The id and the version are inside the seal too, and must match the clear part and the key. */
const PayloadSchema = z.strictObject({
  id: z.string(),
  epoch: z.number().int().min(0),
  seq: z.number().int().min(0),
  value: z.json().optional(),
  asOf: z.number(),
  more: z.boolean(),
  gaps: z.array(z.string()),
});

const STORE = 'rows';
const BY_DAEMON = 'daemon';
const DATABASE_VERSION = 2;

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('indexedDB transaction failed'));
    transaction.onabort = () => reject(transaction.error ?? new Error('indexedDB transaction aborted'));
  });
}

function asked<T>(from: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    from.onsuccess = () => resolve(from.result);
    from.onerror = () => reject(from.error ?? new Error('indexedDB request failed'));
  });
}

/** A row sealed and named, ready to write. */
interface Prepared {
  readonly key: string;
  readonly value: Record<string, unknown>;
  readonly rollbackFrom?: SyncVersion;
  readonly version: SyncVersion;
}

/**
 * The cache in IndexedDB (`fy-sync`, one row per object). EVERY row is SEALED with the same vault the held reads use
 * (`storage/held-store.ts`: AES-GCM under the daemon's non-extractable key; the additional data names the daemon and the
 * row), so the value, the object's id and its gaps never rest in the clear. In the clear are only what the transaction
 * must read to do its work: the row's name (a hash of daemon and object id), its version, its size and when it was last
 * used. Anything on this origin can write a row, so a row that does not open, names another daemon or says another id or
 * version inside than outside is a miss.
 *
 * A wipe of the held store starts a new generation: a load or a write in flight across it is dropped.
 */
export class IndexedDbSyncCache implements SyncCache {
  #database: Promise<IDBDatabase> | undefined;
  /** The vaults this cache is already wired to: a wipe of the held store wipes these rows too. */
  readonly #wired = new WeakSet<HeldVault>();

  constructor(
    private readonly factory: IDBFactory,
    private readonly vaults: (daemonId: string) => HeldVault,
  ) {}

  #open(): Promise<IDBDatabase> {
    this.#database ??= new Promise((resolve, reject) => {
      const opening = this.factory.open(databaseName('sync'), DATABASE_VERSION);
      opening.onupgradeneeded = () => {
        const database = opening.result;
        // The first shape kept rows in the clear: it is dropped, not read.
        if (database.objectStoreNames.contains('objects')) database.deleteObjectStore('objects');
        if (!database.objectStoreNames.contains(STORE))
          database.createObjectStore(STORE, { keyPath: 'key' }).createIndex(BY_DAEMON, 'daemonId', { unique: false });
      };
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error ?? new Error('indexedDB open failed'));
    });
    return this.#database;
  }

  /** The cache's own wipe, run when the held store of this daemon is wiped. */
  #vault(daemonId: string): HeldVault {
    const vault = this.vaults(daemonId);
    if (!this.#wired.has(vault)) {
      this.#wired.add(vault);
      vault.onWipe(() => this.wipe(daemonId));
    }
    return vault;
  }

  async #nameOf(daemonId: string, id: string): Promise<string> {
    return rowIdOf(bindingOf(daemonId, id));
  }

  async load(daemonId: string): Promise<readonly HeldObject[]> {
    const vault = this.#vault(daemonId);
    const generation = vault.generation;
    const database = await this.#open();
    const all = await asked<unknown[]>(
      database.transaction(STORE, 'readonly').objectStore(STORE).index(BY_DAEMON).getAll(daemonId),
    );
    const rows: HeldObject[] = [];
    for (const raw of all) {
      const clear = ClearSchema.safeParse(raw);
      if (!clear.success || clear.data.daemonId !== daemonId) continue;
      const text = await vault.open(clear.data.key, { ...clear.data });
      if (text === undefined) continue;
      const payload = parsePayload(text);
      if (
        payload === undefined ||
        payload.epoch !== clear.data.epoch ||
        payload.seq !== clear.data.seq ||
        (await this.#nameOf(daemonId, payload.id)) !== clear.data.key
      )
        continue;
      rows.push({
        id: payload.id,
        version: { epoch: payload.epoch, seq: payload.seq },
        value: payload.value,
        asOf: payload.asOf,
        more: payload.more,
        gaps: payload.gaps,
        usedAt: clear.data.usedAt,
      });
    }
    return vault.generation === generation ? rows : [];
  }

  async commit(
    daemonId: string,
    rows: readonly HeldObject[],
    drop: readonly string[],
    keep: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    const vault = this.#vault(daemonId);
    const generation = vault.generation;
    const tooBig: string[] = [];
    const prepared: Prepared[] = [];
    for (const row of rows) {
      const plain = JSON.stringify({
        id: row.id,
        epoch: row.version.epoch,
        seq: row.version.seq,
        value: row.value,
        asOf: row.asOf,
        more: row.more,
        gaps: row.gaps,
      });
      const key = await this.#nameOf(daemonId, row.id);
      if (new TextEncoder().encode(plain).byteLength > MAX_ROW_BYTES) {
        tooBig.push(key);
        continue;
      }
      const sealed = await vault.seal(key, plain);
      if (sealed === undefined) return;
      prepared.push({
        key,
        version: row.version,
        ...(row.rollbackFrom === undefined ? {} : { rollbackFrom: row.rollbackFrom }),
        value: {
          key,
          format: RECORD_FORMAT,
          daemonId,
          epoch: row.version.epoch,
          seq: row.version.seq,
          bytes: sealed.data.byteLength,
          usedAt: row.usedAt,
          iv: sealed.iv,
          data: sealed.data,
        },
      });
    }
    const dropped = [...(await Promise.all(drop.map(id => this.#nameOf(daemonId, id)))), ...tooBig];
    const followed = new Set(await Promise.all([...keep].map(id => this.#nameOf(daemonId, id))));
    // A wipe that began while this was sealing has won: nothing sealed under the old standing is written.
    if (vault.generation !== generation) return;
    const database = await this.#open();
    const transaction = database.transaction(STORE, 'readwrite');
    const store = transaction.objectStore(STORE);
    const finished = done(transaction);
    const step = (index: number): void => {
      const next = prepared[index];
      if (next === undefined) {
        for (const key of dropped) store.delete(key);
        const all = store.index(BY_DAEMON).getAll(daemonId);
        all.onsuccess = () => {
          const metas = (all.result as { key: string; bytes: number; usedAt: number }[]).map(row => ({
            key: row.key,
            bytes: row.bytes,
            usedAt: row.usedAt,
          }));
          for (const key of evictedRows(metas, followed)) store.delete(key);
        };
        return;
      }
      const standing = store.get(next.key);
      standing.onsuccess = () => {
        const clear = standing.result as { epoch?: number; seq?: number } | undefined;
        const held =
          clear?.epoch === undefined || clear.seq === undefined ? undefined : { epoch: clear.epoch, seq: clear.seq };
        if (supersedes(next, held)) store.put(next.value);
        step(index + 1);
      };
    };
    step(0);
    await finished;
  }

  async wipe(daemonId: string): Promise<void> {
    const database = await this.#open();
    const transaction = database.transaction(STORE, 'readwrite');
    const store = transaction.objectStore(STORE);
    const finished = done(transaction);
    const keys = await asked<IDBValidKey[]>(store.index(BY_DAEMON).getAllKeys(daemonId));
    for (const key of keys) store.delete(key);
    await finished;
  }
}

function parsePayload(text: string): z.infer<typeof PayloadSchema> | undefined {
  try {
    const parsed = PayloadSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
