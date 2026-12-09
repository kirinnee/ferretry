/**
 * THE ACTION OUTBOX: a press of Run now (or Pause, Resume, Stop) is KEPT first and sent second, so the screen answers the same
 * tick ("Sending…") and a bad link never loses the press or makes it twice. The request id is minted ONCE per press and every
 * resend carries it, so the daemon answers a repeat from its first result. One entry per loop and act: pressing again while one
 * is in flight is that same entry, never a second run.
 *
 *   - `sending`: kept, not yet confirmed. A failure that says nothing about the request (no network, a busy machine) keeps it
 *     here and tries again by backoff (1 s, doubling, 60 s at most).
 *   - `sent`: the daemon confirmed; `held` says it waits for the owner's OK instead of having happened.
 *   - `refused`: the daemon said no, in its own words (for Run now before the runner exists: 501, "not built yet"). Over.
 *
 * DECLARED GAP (G): the outbox lives in this page, not on disk. A reload while `sending` forgets the press; for Run now that
 * means pressing again, which is safe. (The agenda's answers outlive a reload because losing one costs the owner a decision.)
 */
import { isRetryable, type Reply } from './loops-client.ts';

export type Act = 'run' | 'pause' | 'resume' | 'stop';

export interface OutboxEntry {
  readonly id: string;
  readonly loopId: string;
  readonly act: Act;
  readonly state: 'sending' | 'sent' | 'refused';
  /** Confirmed, but waiting for the owner's OK. */
  readonly held: boolean;
  /** The daemon's words when refused. */
  readonly message: string | undefined;
}

export interface OutboxPorts {
  readonly send: (loopId: string, act: Act, requestId: string) => Promise<Reply<{ readonly held: boolean }>>;
  readonly mint: () => string;
  /** Resolves after `ms`; a test hands one that resolves at once. */
  readonly wait: (ms: number) => Promise<void>;
}

export const BACKOFF_FIRST_MS = 1_000;
export const BACKOFF_CAP_MS = 60_000;

const keyOf = (loopId: string, act: Act): string => `${loopId}:${act}`;

export class ActionOutbox {
  readonly #entries = new Map<string, OutboxEntry>();
  readonly #listeners = new Set<() => void>();
  #snapshot: readonly OutboxEntry[] = [];

  constructor(private readonly ports: OutboxPorts) {}

  /** The entries now (a new array only when something changed, so a view can read it as a store snapshot). */
  entries = (): readonly OutboxEntry[] => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Keeps the press and starts sending it; the entry is there before this returns. */
  press(loopId: string, act: Act): OutboxEntry {
    const key = keyOf(loopId, act);
    const live = this.#entries.get(key);
    if (live?.state === 'sending') return live;
    const entry: OutboxEntry = {
      id: this.ports.mint(),
      loopId,
      act,
      state: 'sending',
      held: false,
      message: undefined,
    };
    this.#set(key, entry);
    void this.#deliver(key, entry);
    return entry;
  }

  #set(key: string, entry: OutboxEntry): void {
    this.#entries.set(key, entry);
    this.#snapshot = [...this.#entries.values()];
    for (const listener of this.#listeners) listener();
  }

  async #deliver(key: string, entry: OutboxEntry): Promise<void> {
    let delay = BACKOFF_FIRST_MS;
    for (;;) {
      const answer = await this.ports.send(entry.loopId, entry.act, entry.id);
      if (answer.ok) return this.#set(key, { ...entry, state: 'sent', held: answer.value.held });
      if (!isRetryable(answer.error))
        return this.#set(key, { ...entry, state: 'refused', message: answer.error.message });
      await this.ports.wait(delay);
      delay = Math.min(delay * 2, BACKOFF_CAP_MS);
    }
  }
}
