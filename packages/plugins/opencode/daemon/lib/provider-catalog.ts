/**
 * The provider variable names the model catalog lists, as the last launch (or the start decision before it) read them. Ferrets
 * reserves a login's variables while it BUILDS the launch environment, before the harness launches, and that question is synchronous,
 * so the answer is the last good read, warmed by `start.decide`. A failed or empty read never forgets a name: the set only grows, so an
 * unreadable catalog keeps the policy as conservative as it last was.
 *
 * ONE snapshot per launch decision: only `start.decide` reads (`refresh`); the reservation and the launch strip both read what that
 * left (`names`), so a read between them cannot make them disagree. A launch that no decision preceded (a revive after a restart)
 * reads once, because nothing was read yet (`settled`).
 */
export interface ProviderCatalog {
  /** Reads the catalog again; an unreadable one keeps what was known. Never throws. */
  refresh(): Promise<readonly string[]>;
  /** What is known now, without reading. */
  names(): readonly string[];
  /** Whether any read has succeeded: until one has, a launch reads for itself. */
  settled(): boolean;
}

export function providerCatalog(read: () => Promise<readonly string[]>): ProviderCatalog {
  const known = new Set<string>();
  let readOnce = false;
  return {
    async refresh() {
      try {
        for (const name of await read()) known.add(name);
        readOnce = true;
      } catch {
        // an unreadable catalog never fails a launch and never forgets
      }
      return [...known];
    },
    names: () => [...known],
    settled: () => readOnce,
  };
}
