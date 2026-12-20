/**
 * LOCAL ECHO: what a person just did, shown at once and never mistaken for what the daemon has said.
 *
 * A send, an approval or a Stop is drawn the moment it is made, keyed by the REQUEST ID the action went out under.
 * The entry lives until the daemon's own change proves it (the caller settles it with that id) or the person
 * dismisses it. When the link drops under an entry it becomes `unknown` — it may or may not have arrived — and it STAYS
 * `unknown`: this ledger has no way to send anything, so nothing is ever replayed by itself. Doing it again is a new
 * act by a person, with the same request id so a daemon that already has it answers the first one (§14).
 */

import { MAX_ECHO_BODY_CHARS, MAX_ECHOES } from './limits.ts';

export type EchoKind = 'send' | 'approval' | 'stop';
type EchoState = 'pending' | 'accepted' | 'failed' | 'unknown';

export interface EchoEntry {
  readonly requestId: string;
  readonly kind: EchoKind;
  /** What it was done to: a ferret id, an approval id. */
  readonly target: string;
  /** What to draw (a message's text); the caller's own value, never read by the ledger. */
  readonly body?: string;
  readonly state: EchoState;
  readonly madeAt: number;
  /** The sentence a failure came with. */
  readonly reason?: string;
}

export class EchoLedger {
  readonly #entries = new Map<string, EchoEntry>();
  readonly #listeners = new Set<() => void>();

  constructor(private readonly now: () => number) {}

  /**
   * Draw an action now. A request id already in the ledger is kept as it was (the same act twice is one entry). The ledger
   * is bounded ({@link MAX_ECHOES}): past it the settled entries go first, then the oldest, and a body longer than
   * {@link MAX_ECHO_BODY_CHARS} is not kept (the caller draws its own text).
   */
  begin(requestId: string, kind: EchoKind, target: string, body?: string): EchoEntry {
    const held = this.#entries.get(requestId);
    if (held !== undefined) return held;
    const entry: EchoEntry = {
      requestId,
      kind,
      target,
      ...(body === undefined || body.length > MAX_ECHO_BODY_CHARS ? {} : { body }),
      state: 'pending',
      madeAt: this.now(),
    };
    this.#entries.set(requestId, entry);
    this.#bound();
    this.#changed();
    return entry;
  }

  /** Over the bound: settled entries go first (oldest first), then the oldest of what is left. */
  #bound(): void {
    for (const settled of [true, false]) {
      for (const [id, entry] of this.#entries) {
        if (this.#entries.size <= MAX_ECHOES) return;
        if (settled === (entry.state === 'accepted' || entry.state === 'failed')) this.#entries.delete(id);
      }
    }
  }

  /** The daemon answered the request: accepted, or failed with its sentence. An unknown id changes nothing. */
  settle(requestId: string, outcome: 'accepted' | { readonly failed: string }): void {
    const held = this.#entries.get(requestId);
    if (held === undefined) return;
    this.#entries.set(
      requestId,
      outcome === 'accepted' ? { ...held, state: 'accepted' } : { ...held, state: 'failed', reason: outcome.failed },
    );
    this.#changed();
  }

  /** The daemon's own change shows the act (the message is in the conversation): the echo has done its job. */
  confirm(requestId: string): void {
    if (this.#entries.delete(requestId)) this.#changed();
  }

  /** The daemon's own rows show these acts: their echoes have done their job, and the listeners hear it ONCE. */
  confirmMany(requestIds: readonly string[]): void {
    let any = false;
    for (const id of requestIds) any = this.#entries.delete(id) || any;
    if (any) this.#changed();
  }

  /** Forget every action and its text (the machine was wiped). */
  clear(): void {
    if (this.#entries.size === 0) return;
    this.#entries.clear();
    this.#changed();
  }

  /** The link dropped: every action still waiting for an answer is now `unknown`. Nothing is sent. */
  linkLost(): void {
    let any = false;
    for (const [id, entry] of this.#entries) {
      if (entry.state !== 'pending') continue;
      this.#entries.set(id, { ...entry, state: 'unknown' });
      any = true;
    }
    if (any) this.#changed();
  }

  /** A person clears an entry (they gave up on it, or sent it again under a new act). */
  dismiss(requestId: string): void {
    this.confirm(requestId);
  }

  /** What to draw for one target, oldest first. */
  forTarget(target: string): readonly EchoEntry[] {
    return [...this.#entries.values()].filter(entry => entry.target === target);
  }

  entries(): readonly EchoEntry[] {
    return [...this.#entries.values()];
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #changed(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}
