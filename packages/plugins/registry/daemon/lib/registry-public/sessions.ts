interface LiveGuest {
  readonly registryId: string;
  readonly end: () => void;
}

/** One entry per live guest session, so turning a registry off can end them. The request budget is `GuestBudget`'s. */
export class LiveGuestSessions {
  readonly #live = new Map<string, LiveGuest>();

  get size(): number {
    return this.#live.size;
  }

  track(registryId: string, session: string, end: () => void): () => void {
    const entry: LiveGuest = { registryId, end };
    this.#live.set(session, entry);
    return () => {
      if (this.#live.get(session) === entry) this.#live.delete(session);
    };
  }

  closeRegistry(registryId: string): void {
    for (const [session, entry] of this.#live) {
      if (entry.registryId !== registryId) continue;
      this.#live.delete(session);
      entry.end();
    }
  }
}
