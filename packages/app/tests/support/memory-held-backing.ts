/**
 * A Map-backed {@link HeldBacking} for tests ONLY: the app never uses it (a browser with no IndexedDB gets no device
 * store at all, see `browserHeldStores`). It also carries the hooks a test needs to be "another page on the origin".
 */
import {
  evictions,
  type HeldBacking,
  type HeldCap,
  type HeldMeta,
  type HeldRow,
} from '../../src/storage/held-store.ts';

export class MemoryHeldBacking implements HeldBacking {
  readonly #keys = new Map<string, CryptoKey>();
  readonly #rows = new Map<string, { row: unknown; meta: unknown }>();
  async key(daemonId: string) {
    return this.#keys.get(daemonId);
  }
  async addKey(daemonId: string, key: CryptoKey) {
    const standing = this.#keys.get(daemonId);
    if (standing !== undefined) return standing;
    this.#keys.set(daemonId, key);
    return key;
  }
  async read(_daemonId: string, id: string) {
    return this.#rows.get(id);
  }
  async write(daemonId: string, row: HeldRow, meta: HeldMeta, cap: HeldCap) {
    this.#rows.set(meta.id, { row, meta });
    const mine = [...this.#rows.values()].map(entry => entry.meta as HeldMeta).filter(m => m.daemonId === daemonId);
    for (const id of evictions(mine, cap, meta.id)) this.#rows.delete(id);
  }
  async touch(_daemonId: string, id: string, savedAt: number) {
    const held = this.#rows.get(id);
    if (held === undefined) return false;
    this.#rows.set(id, { row: held.row, meta: { ...(held.meta as HeldMeta), savedAt } });
    return true;
  }
  async drop(_daemonId: string, id: string) {
    this.#rows.delete(id);
  }
  async wipe(daemonId: string) {
    this.#keys.delete(daemonId);
    for (const [id, held] of [...this.#rows]) {
      if ((held.row as { daemonId?: unknown }).daemonId === daemonId || (held.meta as HeldMeta).daemonId === daemonId)
        this.#rows.delete(id);
    }
  }
  /** What a test reads to prove a wipe left nothing, and what a swap test writes through. */
  size(): number {
    return this.#keys.size + this.#rows.size;
  }
  rowIds(): readonly string[] {
    return [...this.#rows.keys()];
  }
  /** A test's way to be "another page on the origin": writes any row under any id. */
  forge(id: string, row: unknown, meta: unknown): void {
    this.#rows.set(id, { row, meta });
  }
  /** Another page replacing the daemon's key row with any value. */
  forgeKey(daemonId: string, key: CryptoKey): void {
    this.#keys.set(daemonId, key);
  }
  peek(id: string): { row: unknown; meta: unknown } | undefined {
    return this.#rows.get(id);
  }
}
