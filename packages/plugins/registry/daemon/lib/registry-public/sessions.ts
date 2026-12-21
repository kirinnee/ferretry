interface LiveGuest {
  readonly registryId: string;
  readonly end: () => void;
  at: number;
  count: number;
}

/** One entry per live guest session. Closing or releasing drops its request budget too. */
export class LiveGuestSessions {
  readonly #live = new Map<string, LiveGuest>();

  get size(): number {
    return this.#live.size;
  }

  track(registryId: string, session: string, end: () => void): () => void {
    const entry: LiveGuest = { registryId, end, at: 0, count: 0 };
    this.#live.set(session, entry);
    return () => {
      if (this.#live.get(session) === entry) this.#live.delete(session);
    };
  }

  allow(session: string, now: number): boolean {
    const entry = this.#live.get(session);
    if (entry === undefined) return false;
    if (now - entry.at >= 60_000) {
      entry.at = now;
      entry.count = 0;
    }
    if (entry.count >= 30) return false;
    entry.count += 1;
    return true;
  }

  closeRegistry(registryId: string): void {
    for (const [session, entry] of this.#live) {
      if (entry.registryId !== registryId) continue;
      this.#live.delete(session);
      entry.end();
    }
  }
}
