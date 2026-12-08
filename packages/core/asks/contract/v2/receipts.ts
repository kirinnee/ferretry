import { sha256Hex } from '../snapshot/sha256.ts';
import { AskConflictError } from './api.ts';

/**
 * What "the same request" means (PLAN §4): the verb and its payload, as the schema read them (so a spelling the schema
 * ignores never makes a request different). The caller is part of the key, never of the digest.
 */
export const digestOf = (verb: string, payload: unknown): string => sha256Hex(JSON.stringify([verb, payload]));

/**
 * The in-memory reference for `requests(caller, id, digest)`: the same caller + id + digest returns the stored result, the
 * same caller + id with another digest is {@link AskConflictError}, another caller is another request. A1's sqlite
 * implements the same rule durably; this one is for the train's bridge and the conformance stub (lost on restart).
 */
export class InMemoryReceipts<Result> {
  readonly #seen = new Map<string, { readonly digest: string; readonly result: Promise<Result> }>();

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
    this.#seen.set(key, { digest, result });
    result.catch(() => this.#seen.delete(key));
    return await result;
  }
}
