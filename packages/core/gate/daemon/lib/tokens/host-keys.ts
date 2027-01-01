import type { GateTokens } from '../api/authentication.ts';

/** How long a read of the key files may take before a caller is told that they can not be read: as long as `fy` waits for a daemon. */
export const KEYS_READ_LIMIT_MS = 60_000;

/** A ferret reads it too, whose key can not be judged either: what is to do is the owner's. */
const unreadable = (why: string): KeysUnread => ({
  kind: 'unreadable',
  sentence: `The daemon can let nobody in: ${why} The owner of this computer puts the file right, then restarts the daemon.`,
});

/** Why no key of this daemon is known: it is still reading them, or it could not. */
export type KeysUnread = { readonly kind: 'reading' } | { readonly kind: 'unreadable'; readonly sentence: string };

/** Where the host's tokens are kept. */
export interface KeyStore {
  load(): Promise<GateTokens>;
  /** The file it is at, or stopped at, as a person finds it under Ferretry's home. */
  at(): string;
}

/**
 * The host's own keys and where their reading stands. NO KEY READ = NOBODY IN, whatever it says: `unread` only chooses the words of a
 * refusal, so that a caller with the right key is not told that the key is wrong.
 *
 * ONE load, shared: the eager load, the wait before the daemon listens and the start job await the same promise, so two loads can never
 * mint twice and leave the accepted token different from the persisted one. A failed load is forgotten, so the start job tries again;
 * until a later one succeeds the keys stay unreadable, never "still reading" anew. (A file the state port itself finds damaged takes
 * Gate's admission away, and then the kernel's dispatcher names it; what ends here is a key that could not be written, or never came.)
 */
export class HostKeys {
  #tokens: GateTokens | undefined;
  #loading: Promise<void> | undefined;
  #failedAt: string | undefined;
  readonly #sinceMs: number;

  constructor(
    private readonly store: KeyStore,
    private readonly nowMs: () => number,
  ) {
    this.#sinceMs = nowMs();
  }

  /** The tokens, or `undefined` until they are read, which refuses every bearer (fail closed). */
  tokens(): GateTokens | undefined {
    return this.#tokens;
  }

  load(): Promise<void> {
    this.#loading ??= this.store.load().then(
      loaded => {
        this.#tokens = loaded;
      },
      (error: unknown) => {
        this.#loading = undefined;
        this.#failedAt = this.store.at();
        throw error;
      },
    );
    return this.#loading;
  }

  /** `undefined` once the keys are known. */
  unread(): KeysUnread | undefined {
    if (this.#tokens !== undefined) return undefined;
    if (this.#failedAt !== undefined)
      return unreadable(`it could not read or write its own key file ${this.#failedAt}. Its log says why.`);
    // Nothing has failed yet, so the log is not named: it holds no line about it.
    return this.nowMs() - this.#sinceMs < KEYS_READ_LIMIT_MS
      ? { kind: 'reading' }
      : unreadable(`its own key file ${this.store.at()} has not been read for more than a minute.`);
  }
}
