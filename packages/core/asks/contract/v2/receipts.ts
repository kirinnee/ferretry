import { sha256Hex } from '../snapshot/sha256.ts';
import { AskConflictError } from './api.ts';

/**
 * What "the same request" means (PLAN §4): the verb and its payload, as the schema read them (so a spelling the schema
 * ignores never makes a request different). The caller is part of the key, never of the digest.
 */
export const digestOf = (verb: string, payload: unknown): string => sha256Hex(JSON.stringify([verb, payload]));

/** The bounds an in-memory reference keeps (L1): at most this many entries, none older than this. */
export const MEMORY_MAX_ENTRIES = 10_000;
export const MEMORY_TTL_MS = 7 * 24 * 60 * 60 * 1_000;

export interface BoundedOptions {
  readonly max?: number;
  readonly ttlMs?: number;
  /** Milliseconds: the daemon's clock (`kernel.clock.nowMs`). Absent, entries never age out and only the count caps them. */
  readonly now?: () => number;
}

/**
 * A Map that forgets: least recently used first once it holds `max` entries, and anything not touched for `ttlMs`. The
 * train's bridge keeps every side table in one, so a daemon that runs for days does not grow without limit. A forgotten
 * entry is a miss, which every caller already handles.
 */
export class BoundedMap<K, V> {
  readonly #entries = new Map<K, { readonly value: V; readonly at: number }>();
  readonly #max: number;
  readonly #ttlMs: number;
  readonly #now: () => number;

  constructor({ max = MEMORY_MAX_ENTRIES, ttlMs = MEMORY_TTL_MS, now = () => 0 }: BoundedOptions = {}) {
    this.#max = max;
    this.#ttlMs = ttlMs;
    this.#now = now;
  }

  get size(): number {
    return this.#entries.size;
  }

  get(key: K): V | undefined {
    const found = this.#entries.get(key);
    if (found === undefined) return undefined;
    if (this.#now() - found.at > this.#ttlMs) {
      this.#entries.delete(key);
      return undefined;
    }
    // Touch: the most recently used entry moves to the end.
    this.#entries.delete(key);
    this.#entries.set(key, { value: found.value, at: this.#now() });
    return found.value;
  }

  set(key: K, value: V, keep: (old: V) => boolean = () => false): void {
    this.#entries.delete(key);
    this.#entries.set(key, { value, at: this.#now() });
    this.#trim(keep);
  }

  delete(key: K): void {
    this.#entries.delete(key);
  }

  /** Drops the oldest entries past the cap, or past the ttl; an entry `keep` names is never dropped (a pending request). */
  #trim(keep: (value: V) => boolean): void {
    const now = this.#now();
    for (const [key, entry] of this.#entries) {
      if (this.#entries.size <= this.#max && now - entry.at <= this.#ttlMs) return;
      if (!keep(entry.value)) this.#entries.delete(key);
    }
  }
}

interface Receipt<Result> {
  readonly digest: string;
  readonly result: Promise<Result>;
  settled: boolean;
}

/**
 * The in-memory reference for `requests(caller, id, digest)`: the same caller + id + digest returns the stored result, the
 * same caller + id with another digest is {@link AskConflictError}, another caller is another request. A1's sqlite
 * implements the same rule durably; this one is for the train's bridge and the conformance stub (lost on restart), and is
 * bounded: 10,000 receipts, 7 days (the daemon's own `requests` window), a pending one never dropped.
 */
export class InMemoryReceipts<Result> {
  readonly #seen: BoundedMap<string, Receipt<Result>>;

  constructor(options: BoundedOptions = {}) {
    this.#seen = new BoundedMap(options);
  }

  get size(): number {
    return this.#seen.size;
  }

  /** Runs `act` once per (caller, id): a retry returns the first result. */
  async once(by: string, requestId: string, digest: string, act: () => Promise<Result>): Promise<Result> {
    const key = `${by}\u0000${requestId}`;
    const known = this.#seen.get(key);
    if (known !== undefined) {
      if (known.digest !== digest) throw new AskConflictError(requestId);
      return await known.result;
    }
    // The pending act is what is kept, so a second call that arrives while the first runs waits for it, never repeats it.
    const result = act();
    const receipt: Receipt<Result> = { digest, result, settled: false };
    this.#seen.set(key, receipt, old => !old.settled);
    result.then(
      () => {
        receipt.settled = true;
      },
      () => this.#seen.delete(key),
    );
    return await result;
  }
}
