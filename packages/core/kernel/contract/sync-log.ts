import type { JsonValue } from '@ferretry/std';
import type { SyncRecord, SyncSnapshot, SyncVersion } from './sync.ts';

/**
 * What a {@link SyncSource} owner needs and the kernel does not keep: each object's history. One engine holds the
 * versioned documents of one source (or of several that share a reader); the source's `head`, `since`, `snapshot` and
 * `follow` answer straight from it. The owner reads a document through `read` and says when it may have moved
 * ({@link VersionedObjects.refresh}); the engine diffs, versions and tells followers. It never reads on its own schedule.
 *
 * An object is followed from the first read that finds it, and forgotten when the least recently used one is not followed
 * by anybody and the engine is full. A forgotten object that comes back starts at a version above every one it issued
 * before, so a device holding an old version is reset rather than told "nothing changed".
 */

/** The most records one object keeps for a resume; a device further behind is reset. */
const DEFAULT_KEEP = 256;
/** The most objects held at once; past it the least recently used UNFOLLOWED one is forgotten. */
const DEFAULT_MAX_OBJECTS = 512;

/** A page of a document that is too large for one reset, newest part first, with the statement that more exists. */
export interface SyncPage {
  readonly page: JsonValue;
  readonly more: boolean;
}

export interface VersionedObjectsOptions {
  /** The epoch every version carries: the DATA's. A process that cannot continue its history picks a new one. */
  readonly epoch: number;
  readonly keep?: number;
  readonly maxObjects?: number;
  /**
   * Cuts a document to `maxBytes` of JSON for a reset. Absent, a document that does not fit has no snapshot (the
   * object is ended, as the kernel says of a snapshot that does not fit).
   */
  readonly fit?: (document: JsonValue, maxBytes: number) => SyncPage | undefined;
}

interface Held {
  document: JsonValue;
  seq: number;
  log: SyncRecord[];
  readonly listeners: Set<(record: SyncRecord) => void>;
}

const isObject = (value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A JSON pointer segment: `~` and `/` escaped (RFC 6901). */
const segment = (key: string): string => key.replaceAll('~', '~0').replaceAll('/', '~1');

/**
 * The RFC 6902 operations that turn `before` into `after`: `add` (which replaces an existing member) and `remove` only, and only
 * into objects; an array, a string or a number that changed is added whole at its path. Objects that are the same instance
 * are skipped without a look, which is what keeps a large document of mostly unchanged rows cheap.
 */
export function diffJson(before: JsonValue, after: JsonValue, path = ''): JsonValue[] {
  if (before === after) return [];
  if (!isObject(before) || !isObject(after)) return [{ op: 'add', path, value: after }];
  const operations: JsonValue[] = [];
  for (const key of Object.keys(before))
    if (!(key in after)) operations.push({ op: 'remove', path: `${path}/${segment(key)}` });
  for (const key of Object.keys(after)) {
    const next = after[key] as JsonValue;
    if (!(key in before)) operations.push({ op: 'add', path: `${path}/${segment(key)}`, value: next });
    else operations.push(...diffJson(before[key] as JsonValue, next, `${path}/${segment(key)}`));
  }
  return operations;
}

/** JSON bytes of a value, as the wire counts them. */
export const jsonBytes = (value: JsonValue): number => new TextEncoder().encode(JSON.stringify(value)).length;

export class VersionedObjects {
  readonly #objects = new Map<string, Held>();
  /** The highest seq any object here ever issued: a returning object starts above it. */
  #high = 0;
  readonly #keep: number;
  readonly #max: number;

  constructor(
    private readonly read: (id: string) => JsonValue | undefined,
    private readonly options: VersionedObjectsOptions,
  ) {
    this.#keep = options.keep ?? DEFAULT_KEEP;
    this.#max = options.maxObjects ?? DEFAULT_MAX_OBJECTS;
  }

  /** The object's newest version, or `undefined` when the owner has no such document. */
  head(id: string): SyncVersion | undefined {
    const held = this.#held(id);
    return held === undefined ? undefined : { epoch: this.options.epoch, seq: held.seq };
  }

  since(id: string, from: SyncVersion, limit: number): readonly SyncRecord[] | undefined {
    const held = this.#objects.get(id);
    if (held === undefined || from.epoch !== this.options.epoch || from.seq > held.seq) return undefined;
    const first = held.log[0];
    // The kept run must start at or before the version after `from`, or a record between them is missing.
    if (first !== undefined && first.version.seq > from.seq + 1) return undefined;
    if (first === undefined && held.seq !== from.seq) return undefined;
    return held.log.filter(record => record.version.seq > from.seq).slice(0, limit);
  }

  snapshot(id: string, maxBytes: number): SyncSnapshot | undefined {
    const held = this.#held(id);
    if (held === undefined) return undefined;
    const version = { epoch: this.options.epoch, seq: held.seq };
    if (jsonBytes(held.document) <= maxBytes) return { version, page: held.document, more: false };
    const cut = this.options.fit?.(held.document, maxBytes);
    return cut === undefined ? undefined : { version, page: cut.page, more: cut.more };
  }

  follow(id: string, listener: (record: SyncRecord) => void): () => void {
    const held = this.#held(id);
    if (held === undefined) return () => undefined;
    held.listeners.add(listener);
    return () => held.listeners.delete(listener);
  }

  /** Whether the engine holds this object now (a read has found it and it has not been forgotten). */
  has(id: string): boolean {
    return this.#objects.has(id);
  }

  /**
   * The owner says the document may have moved. An object nobody has read is not held and costs nothing. A held one is
   * read again: a change becomes one record, a document that is gone becomes a `remove` of the whole value and the object is forgotten.
   */
  refresh(id: string): void {
    const held = this.#objects.get(id);
    if (held === undefined) return;
    const next = this.read(id);
    if (next === undefined) {
      this.#objects.delete(id);
      this.#push(held, [{ op: 'remove', path: '' }]);
      return;
    }
    const operations = diffJson(held.document, next);
    if (operations.length === 0) return;
    held.document = next;
    this.#push(held, operations);
  }

  /**
   * Like {@link refresh}, but every follower is answered with a RESET (the state at a version) and so is every device that
   * resumes from before it, whether or not the document moved. For a fact a snapshot carries and a patch cannot: that the page
   * is not the whole state (`more`). It burns one version, so the next record is not the one a follower expects.
   */
  resync(id: string): void {
    const held = this.#objects.get(id);
    if (held === undefined) return;
    const next = this.read(id);
    if (next === undefined) {
      this.#objects.delete(id);
      this.#push(held, [{ op: 'remove', path: '' }]);
      return;
    }
    held.document = next;
    held.seq += 1;
    this.#push(held, [{ op: 'add', path: '', value: next }]);
  }

  /** Every held id, for an owner that refreshes all of one kind. */
  held(): readonly string[] {
    return [...this.#objects.keys()];
  }

  #push(held: Held, patch: JsonValue[]): void {
    held.seq += 1;
    this.#high = Math.max(this.#high, held.seq);
    const record: SyncRecord = {
      version: { epoch: this.options.epoch, seq: held.seq },
      change: { op: 'patch', patch },
    };
    held.log.push(record);
    if (held.log.length > this.#keep) held.log.splice(0, held.log.length - this.#keep);
    for (const listener of [...held.listeners]) {
      try {
        listener(record);
      } catch {
        // One follower failing never stops the others, or the owner's change.
      }
    }
  }

  #held(id: string): Held | undefined {
    const known = this.#objects.get(id);
    if (known !== undefined) {
      // Most recently used goes last.
      this.#objects.delete(id);
      this.#objects.set(id, known);
      return known;
    }
    const document = this.read(id);
    if (document === undefined) return undefined;
    this.#high += 1;
    const created: Held = { document, seq: this.#high, log: [], listeners: new Set() };
    this.#objects.set(id, created);
    this.#forget(id);
    return created;
  }

  #forget(keep: string): void {
    for (const [id, held] of this.#objects) {
      if (this.#objects.size <= this.#max) return;
      if (id !== keep && held.listeners.size === 0) this.#objects.delete(id);
    }
  }
}
