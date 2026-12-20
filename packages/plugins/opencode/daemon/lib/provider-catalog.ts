/**
 * The provider variable names the model catalog lists, as the last launch (or the start decision before it) read them. Ferrets
 * reserves a login's variables while it BUILDS the launch environment, before the harness launches, and that question is synchronous,
 * so the answer is the last good read, warmed by `start.decide`. A failed or empty read never forgets a name: the set only grows, so an
 * unreadable catalog keeps the policy as conservative as it last was.
 */
export interface ProviderCatalog {
  /** Reads the catalog again; an unreadable one keeps what was known. Never throws. */
  refresh(): Promise<readonly string[]>;
  /** What is known now, without reading. */
  names(): readonly string[];
}

export function providerCatalog(read: () => Promise<readonly string[]>): ProviderCatalog {
  const known = new Set<string>();
  return {
    async refresh() {
      try {
        for (const name of await read()) known.add(name);
      } catch {
        // an unreadable catalog never fails a launch and never forgets
      }
      return [...known];
    },
    names: () => [...known],
  };
}
