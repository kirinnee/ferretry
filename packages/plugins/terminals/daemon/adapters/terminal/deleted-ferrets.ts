/** How many ferrets one pass asks about before it lets other work run. */
const ASKED_PER_TURN = 8;

/** One place where Terminals keeps something per ferret. */
export interface KeptPerFerret {
  /** The ferrets it holds something of that no running ferret needs: never one whose pane is still registered. */
  ferrets(): Promise<readonly string[]>;
  /** Removes what it holds of this ferret; `false` when it could not be removed whole (the next pass tries again). */
  forget(ferret: string): Promise<boolean>;
}

/**
 * WHAT TERMINALS KEEPS OF A DELETED FERRET GOES (docs/retention.md). A deletion announces nothing, so Ferrets is asked about each name:
 * only a deletion it says is FINISHED (`true`) takes anything. `false` (the ferret is there, archived or not) and `undefined` (nobody can
 * say yet) keep everything. A place that fails takes nothing from the other ones. Answers how many removals were made.
 */
export async function forgetDeletedFerrets(options: {
  readonly places: readonly KeptPerFerret[];
  readonly deleted: (ferret: string) => Promise<boolean | undefined>;
  readonly pause: () => Promise<void>;
  readonly signal: AbortSignal;
  /** Told how many places or ferrets could not be cleaned in this pass, once, when any could not. */
  readonly failed: (count: number) => void;
}): Promise<number> {
  let removed = 0;
  let failed = 0;
  let asked = 0;
  for (const place of options.places) {
    const names = await place.ferrets().catch(() => undefined);
    if (names === undefined) {
      failed += 1;
      continue;
    }
    for (const ferret of names) {
      if (options.signal.aborted) return removed;
      try {
        if ((await options.deleted(ferret)) === true) {
          if (await place.forget(ferret)) removed += 1;
          else failed += 1;
        }
      } catch {
        failed += 1;
      }
      asked += 1;
      if (asked % ASKED_PER_TURN === 0) await options.pause();
    }
  }
  if (failed > 0) options.failed(failed);
  return removed;
}
