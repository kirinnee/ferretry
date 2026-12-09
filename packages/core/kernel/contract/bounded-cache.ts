/**
 * A cache that cannot grow past a declared limit (CORE-7). TYPES ONLY: the implementation is the kernel's, and
 * the unbounded caches named in the plan (`ProbeCache`, `CommandCache`, held reads) adopt it one PR at a time.
 */

/** The limits a cache declares; at least one is required, so a `BoundedCache` is never unbounded. */
export type BoundedCacheLimits =
  | { readonly maxEntries: number; readonly maxBytes?: number }
  | { readonly maxEntries?: number; readonly maxBytes: number };

/** How a full cache decides what leaves. Least-recently-used is the only policy. */
export type EvictionPolicy = 'lru';

export interface BoundedCacheOptions<V = unknown> {
  readonly limits: BoundedCacheLimits;
  readonly policy?: EvictionPolicy;
  /** The bytes one value takes; absent, `maxBytes` cannot be enforced and is refused at construction. */
  readonly sizeOf?: (value: V) => number;
}

export interface BoundedCache<K, V> {
  get(key: K): V | undefined;
  /** Stores a value, evicting the least recently used until both limits hold. */
  set(key: K, value: V): void;
  delete(key: K): boolean;
  clear(): void;
  readonly size: number;
  readonly bytes: number;
}
