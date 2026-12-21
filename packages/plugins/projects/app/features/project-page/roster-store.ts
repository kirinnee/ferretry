/**
 * THE FERRET ROSTER A PROJECT'S PAGE READS, kept per daemon (one store per client). The page needs the whole roster only
 * for the Ferrets tab and the Files tab's link into a ferret, so it is read when one of those opens and not before; the last
 * good reading is kept across tab changes, and a read that fails after a good one keeps the rows and says so.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { ProjectsClient } from '../../lib/client.ts';
import { reasonOf } from '../../lib/client.ts';
import { type FerretRow, readFerrets } from '../../lib/ferrets.ts';

/** The roster as the page reads it: not yet read (`ferrets: null`, no failure), failed with nothing, stale, or ready. */
export interface RosterReading {
  readonly ferrets: readonly FerretRow[] | null;
  readonly failure: string | null;
}

const UNREAD: RosterReading = { ferrets: null, failure: null };

class RosterStore {
  #reading: RosterReading = UNREAD;
  readonly #listeners = new Set<() => void>();
  /** The read in flight, so two openings of a tab in one breath are one read. */
  #inFlight: Promise<void> | undefined;

  constructor(private readonly client: ProjectsClient) {}

  readonly snapshot = (): RosterReading => this.#reading;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Reads now. A failure never blanks a good list. */
  load(): Promise<void> {
    this.#inFlight ??= readFerrets(this.client)
      .then(rows => this.#set({ ferrets: rows, failure: null }))
      .catch((cause: unknown) => this.#set({ ferrets: this.#reading.ferrets, failure: reasonOf(cause) }))
      .finally(() => {
        this.#inFlight = undefined;
      });
    return this.#inFlight;
  }

  #set(next: RosterReading): void {
    this.#reading = next;
    for (const listener of this.#listeners) listener();
  }
}

const STORES = new WeakMap<ProjectsClient, RosterStore>();

const storeOf = (client: ProjectsClient): RosterStore => {
  const known = STORES.get(client);
  if (known !== undefined) return known;
  const made = new RosterStore(client);
  STORES.set(client, made);
  return made;
};

/** The roster, read each time `wanted` becomes true (a tab that needs it opens) and kept while it is not. */
export function useFerretRoster(client: ProjectsClient, wanted: boolean): RosterReading {
  const store = storeOf(client);
  useEffect(() => {
    if (wanted) void store.load();
  }, [store, wanted]);
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}
