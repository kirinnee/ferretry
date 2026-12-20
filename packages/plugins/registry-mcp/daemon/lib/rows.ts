/**
 * THE ROWS KEPT, in parts of at most a thousand. One part is the most that is ever encoded, decoded, checked or
 * handed to Find at once, so no step of keeping or serving a list of a hundred thousand rows holds the daemon's thread
 * for long. A part that changed is marked, so a save writes only those.
 */
import { MCP_REGISTRY_PART_ROWS, type McpRegistryCachedRow } from '../../contract/index.ts';

export interface RowPart {
  rows: McpRegistryCachedRow[];
  /** The file this part's rows were last written to; absent when they were never written. */
  file?: string;
  /** Changed since it was written. */
  dirty: boolean;
}

interface Place {
  readonly part: RowPart;
  at: number;
}

export class RowStore {
  readonly #parts: RowPart[] = [];
  readonly #places = new Map<string, Place>();
  /** Files of parts that no longer exist: removed by the next save. */
  readonly gone: string[] = [];

  /** A store restored from parts already written (each one `file`, none dirty). */
  static restored(parts: readonly { readonly file: string; readonly rows: McpRegistryCachedRow[] }[]): RowStore {
    const store = new RowStore();
    for (const { file, rows } of parts) {
      const part: RowPart = { rows, file, dirty: false };
      store.#parts.push(part);
      for (const [at, row] of rows.entries()) store.#places.set(row[0], { part, at });
    }
    return store;
  }

  get size(): number {
    return this.#places.size;
  }

  get parts(): readonly RowPart[] {
    return this.#parts;
  }

  /** One part as the entries Find reads, or `undefined` past the last. */
  part(index: number): readonly McpRegistryCachedRow[] | undefined {
    return this.#parts[index]?.rows;
  }

  /** Puts a row: replaces the one of that name, else adds it while there is room (\`max\` rows at most). */
  upsert(row: McpRegistryCachedRow, max: number): boolean {
    const place = this.#places.get(row[0]);
    if (place !== undefined) {
      place.part.rows[place.at] = row;
      place.part.dirty = true;
      return true;
    }
    if (this.#places.size >= max) return false;
    let part = this.#parts.at(-1);
    if (part === undefined || part.rows.length >= MCP_REGISTRY_PART_ROWS) {
      part = { rows: [], dirty: true };
      this.#parts.push(part);
    }
    part.rows.push(row);
    part.dirty = true;
    this.#places.set(row[0], { part, at: part.rows.length - 1 });
    return true;
  }

  /** Takes a row out: the last row of its part fills its place, and a part left empty goes. */
  remove(name: string): void {
    const place = this.#places.get(name);
    if (place === undefined) return;
    const { part, at } = place;
    const last = part.rows.pop() as McpRegistryCachedRow;
    if (at < part.rows.length) {
      part.rows[at] = last;
      const moved = this.#places.get(last[0]);
      if (moved !== undefined) moved.at = at;
    }
    this.#places.delete(name);
    part.dirty = true;
    if (part.rows.length === 0) {
      this.#parts.splice(this.#parts.indexOf(part), 1);
      if (part.file !== undefined) this.gone.push(part.file);
    }
  }
}

/** When a cache was read, and what the next read asks from. */
export interface CacheMeta {
  readonly since: string;
  readonly fullAt: number;
  readonly checkedAt: number;
}

interface KeptCache {
  readonly meta: CacheMeta;
  readonly store: RowStore;
}

/** The kept rows, in parts a thousand rows at most, with a small head file written last that names them. */
export interface CacheStore {
  /** What was kept, or nothing: a head that is missing or damaged, or a part it names that is, is no cache at all. */
  load(): Promise<KeptCache | undefined>;
  /**
   * Writes the parts that changed (each under a new name), then the head, then removes the parts nothing names. `live`
   * is asked before every write and throws when this save is no longer wanted: nothing is written after it does.
   */
  save(store: RowStore, meta: CacheMeta, live: () => void): Promise<void>;
  /** Removes the head and every part. */
  clear(): Promise<void>;
}
