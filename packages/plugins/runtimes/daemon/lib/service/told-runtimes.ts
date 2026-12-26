import type { RuntimeSummary } from '../../../contract/index.ts';

/**
 * TELLING THE VIEWS WHAT MOVED, after every publish. A login's own runtime has no file, so no file moved when a login
 * was added, signed in or signed out, and the views (which listen for `runtimes.changed`) heard nothing and kept showing the
 * list they had read. This is the one place that closes it: after a publish it reads every runtime (its name, whether a start
 * would take it, and why not), compares that with what the views were last told, and names the runtimes that moved. Nothing
 * moved, nothing is sent; the event stays what it was (names only).
 *
 * The first reading is the baseline and is never told: nobody has read a list yet that it could change. One reading runs at a
 * time and a call that arrives meanwhile earns exactly one more reading after it (as `fleet-from-files.ts`), so a burst of
 * publishes is one telling. A reading that fails is said once and never thrown: the next publish reads again.
 */
export interface ToldRuntimesDeps {
  /** Every runtime: its name, and whether a start would take it (with the reason when not). */
  read(): Promise<readonly { readonly name: string; readonly canStart: boolean; readonly why?: string }[]>;
  /** The names that moved, sorted. */
  tell(names: readonly string[]): void;
  warn(message: string): void;
}

export interface ToldRuntimes {
  /**
   * Read after a publish and tell what moved; resolves when it is done (and any call that arrived meanwhile). Never rejects.
   * `already` names runtimes the caller has just told the views about itself (a timer that switched one back on): they are
   * taken into what was told, and not told twice.
   */
  after(already?: readonly string[]): Promise<void>;
  /**
   * Of these names, the ones the views were last told (or left at) as NOT startable: a timer that switched runtimes back on
   * tells only those, because a reading that already found one startable has told it. Before the first reading: all of them.
   */
  unheard(names: readonly string[]): readonly string[];
}

export function toldRuntimes(deps: ToldRuntimesDeps): ToldRuntimes {
  let told: ReadonlyMap<string, string> | undefined;
  let running: Promise<void> | undefined;
  let again = false;
  const skip = new Set<string>();

  const once = async (): Promise<void> => {
    const rows = await deps.read();
    const now = new Map(rows.map(row => [row.name, row.canStart ? 'ready' : `not ready: ${row.why ?? ''}`] as const));
    const before = told;
    told = now;
    if (before === undefined) return;
    const moved = [...new Set([...before.keys(), ...now.keys()])]
      .filter(name => before.get(name) !== now.get(name))
      .toSorted()
      .filter(name => !skip.has(name));
    skip.clear();
    if (moved.length > 0) deps.tell(moved);
  };

  const loop = async (): Promise<void> => {
    do {
      again = false;
      try {
        await once();
      } catch (error) {
        deps.warn(
          `the runtimes could not be read to tell the views what moved: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } while (again);
  };

  return {
    unheard: names => (told === undefined ? names : names.filter(name => told?.get(name) !== 'ready')),
    after: async (already = []) => {
      for (const name of already) skip.add(name);
      if (running !== undefined) {
        again = true;
        await running;
        return;
      }
      running = loop().finally(() => {
        running = undefined;
      });
      await running;
    },
  };
}

/** The runtimes' own list (`RuntimesApi.list`), told by names: the caller publishes `runtimes.changed`, names only, as ever. */
export const toldRuntimesFrom = (
  api: { list(): Promise<readonly Pick<RuntimeSummary, 'id' | 'launch'>[]> },
  publish: (names: readonly string[]) => void,
  log: { warn(message: string): void },
): ToldRuntimes =>
  toldRuntimes({
    read: async () =>
      (await api.list()).map(row => ({
        name: row.id,
        canStart: row.launch.available,
        ...(row.launch.available ? {} : { why: row.launch.reason }),
      })),
    tell: publish,
    warn: message => log.warn(message),
  });
