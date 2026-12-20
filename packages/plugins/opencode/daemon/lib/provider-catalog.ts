/**
 * The provider variable names the model catalog lists. Ferrets reserves a login's variables while it BUILDS the launch environment,
 * before the harness launches, and that question is synchronous and names no ferret, so the reservation answers from the SHARED set:
 * the last good read, which only ever grows (an unreadable or empty read never forgets a name).
 *
 * A launch decides what to STRIP from ONE launch-local snapshot instead: the names its own start decision read (`decide`), kept for
 * that ferret and spent by its launch (`launchSnapshot`). Nothing in a launch re-reads the shared set, so another ferret's decision
 * growing it between this ferret's reservation and launch cannot change what this launch strips. The two never disagree because the
 * shared set only grows: the snapshot is a SUBSET of what the reservation reads (it was read first), so a name the launch strips is
 * always one the reservation reserved, and a name the reservation passed through is never one the launch exempts as the login's own.
 * A launch no decision preceded has an empty snapshot (the built-in lists and the shape still hold), never a read of its own.
 */
export interface ProviderCatalog {
  /** Reads the shared catalog again; an unreadable one keeps what was known. Never throws. */
  refresh(): Promise<readonly string[]>;
  /** What the shared set holds now, without reading: the reservation's answer. */
  names(): readonly string[];
  /** One launch decision's read: refreshes the shared set and keeps exactly what it read as `ferret`'s own snapshot. Never throws. */
  decide(ferret: string): Promise<readonly string[]>;
  /** The snapshot `ferret`'s decision took, spent by this ask; empty when no decision preceded the launch. */
  launchSnapshot(ferret: string): readonly string[];
}

/** Decisions whose launch never came (a refused start) keep a snapshot only until newer ones push it out. */
const KEPT_SNAPSHOTS = 256;

export function providerCatalog(read: () => Promise<readonly string[]>): ProviderCatalog {
  const known = new Set<string>();
  const snapshots = new Map<string, readonly string[]>();
  const refresh = async (): Promise<readonly string[]> => {
    try {
      for (const name of await read()) known.add(name);
    } catch {
      // an unreadable catalog never fails a launch and never forgets
    }
    return [...known];
  };
  return {
    refresh,
    names: () => [...known],
    async decide(ferret) {
      const snapshot = Object.freeze(await refresh());
      snapshots.delete(ferret);
      snapshots.set(ferret, snapshot);
      for (const oldest of snapshots.keys()) {
        if (snapshots.size <= KEPT_SNAPSHOTS) break;
        snapshots.delete(oldest);
      }
      return snapshot;
    },
    launchSnapshot(ferret) {
      const snapshot = snapshots.get(ferret) ?? [];
      snapshots.delete(ferret);
      return snapshot;
    },
  };
}
