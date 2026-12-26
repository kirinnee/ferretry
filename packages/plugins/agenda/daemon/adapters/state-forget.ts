import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import {
  MODES,
  NOTICES,
  NUDGES,
  REST_NUDGES,
  type ModesFile,
  type NoticesFile,
  type NudgesFile,
  type RestNudgesFile,
  SEEN,
  type SeenFile,
} from '../../contract/index.ts';

/** `record` without `key`; the SAME object when `key` is not there (so "nothing to drop" is `===`). */
function without<V>(record: Record<string, V>, key: string): Record<string, V> {
  if (!(key in record)) return record;
  const { [key]: _gone, ...rest } = record;
  return rest;
}

/** `outer[ferret]` without `inner`; a ferret left with no row at all is removed too. The SAME object when `inner` is not there. */
function withoutInner<V>(
  outer: Record<string, Record<string, V>>,
  ferret: string,
  inner: string,
): Record<string, Record<string, V>> {
  const held = outer[ferret];
  if (held === undefined || !(inner in held)) return outer;
  const rest = without(held, inner);
  return Object.keys(rest).length === 0 ? without(outer, ferret) : { ...outer, [ferret]: rest };
}

/**
 * WHAT THE AGENDA FORGETS WHEN AN ASK OR A FERRET IS ARCHIVED (PLAN §13c). `seen.json`, `modes.json`, `nudges.json` and
 * `rest-nudges.json` hold one row per ferret (and per ask) that only ever grew; a row about an archived ask or an archived
 * ferret can never matter again (an archived ask is neither shown nor nudged, and a ferret that comes back adopts the machine
 * default again). Each file is read first and written ONLY when a row is there, so an event for something the agenda never
 * recorded writes nothing. Idempotent: a second call finds nothing.
 */
export class StateForgetter {
  constructor(private readonly state: StatePort) {}

  /** The seen marks and the rest-nudge counters of one ask. */
  async ask(ferret: string, ask: string): Promise<void> {
    // An ask's id is the machine's, so its notice mark needs no ferret, and an archived ferret leaves none behind.
    await this.rewrite(NOTICES, (file?: NoticesFile) =>
      file === undefined || !(ask in file.seen) ? undefined : { ...file, seen: without(file.seen, ask) },
    );
    await this.rewrite(SEEN, (file?: SeenFile) => {
      if (file === undefined) return undefined;
      const seen = withoutInner(file.seen, ferret, ask);
      return seen === file.seen ? undefined : { format: 1 as const, seen };
    });
    await this.rewrite(REST_NUDGES, (file?: RestNudgesFile) => {
      if (file === undefined) return undefined;
      const ferrets = withoutInner(file.ferrets, ferret, ask);
      return ferrets === file.ferrets ? undefined : { format: 1 as const, ferrets };
    });
  }

  /** Everything recorded about one ferret, in all four files. */
  async ferret(ferret: string): Promise<void> {
    await this.rewrite(SEEN, (file?: SeenFile) =>
      file === undefined || !(ferret in file.seen)
        ? undefined
        : { format: 1 as const, seen: without(file.seen, ferret) },
    );
    await this.rewrite(MODES, (file?: ModesFile) =>
      file === undefined || !(ferret in file.modes)
        ? undefined
        : { format: 1 as const, modes: without(file.modes, ferret) },
    );
    await this.rewrite(NUDGES, (file?: NudgesFile) =>
      file === undefined || !(ferret in file.nudged)
        ? undefined
        : { format: 1 as const, nudged: without(file.nudged, ferret) },
    );
    await this.rewrite(REST_NUDGES, (file?: RestNudgesFile) =>
      file === undefined || !(ferret in file.ferrets)
        ? undefined
        : { format: 1 as const, ferrets: without(file.ferrets, ferret) },
    );
  }

  /**
   * Reads the file, and rewrites it only if `change` finds a row to drop; the rewrite is made over what is there NOW (a write
   * may have landed since the read), and a file that no longer holds the row is left as it is.
   */
  private async rewrite<Shape>(
    def: StateFileDef<string, Shape>,
    change: (file?: Shape) => Shape | undefined,
  ): Promise<void> {
    const read = await this.state.read(def);
    if (!read.ok) throw new Error(read.error.sentence);
    if (change(read.value) === undefined) return;
    const result = await this.state.update(def, current => change(current) ?? (current as Shape));
    if (!result.ok) throw new Error(result.error.sentence);
  }
}
