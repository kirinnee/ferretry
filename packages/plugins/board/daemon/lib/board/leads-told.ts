import type { Asleep, FerretTold, LeadTold, LooksTaken } from '../../../contract/index.ts';
import type { LeadToldReader } from './ports.ts';

interface Named {
  readonly tasks: ReadonlyMap<string, LeadTold>;
  readonly ferrets: ReadonlyMap<string, FerretTold>;
}

const latest = <Told extends { readonly at: string }>(told: readonly (Told | undefined)[]): Told | undefined => {
  let last: Told | undefined;
  for (const next of told)
    if (next !== undefined && (last === undefined || Date.parse(next.at) > Date.parse(last.at))) last = next;
  return last;
};

/**
 * WHAT THE LEAD OF A TASK WAS TOLD, as the Board holds it in memory: a reason for a task to stand (`why-stands.ts`). Whoever tells
 * leads names, before it looks at the board, everything it still remembers, so a restart loses nothing and what it names no more is
 * over. Two tellers never take each other's word away; of two words about one task the later one counts. With it comes what the lead of a
 * ferret was told about that ferret, and when nobody looked (`have-it.ts`).
 */
export class LeadsTold implements LeadToldReader {
  readonly #by = new Map<string, Named>();
  #asleep: readonly Asleep[] = [];

  /** Everything `teller` has told and still remembers, in the place of what it named before. */
  tell(teller: string, all: readonly LeadTold[], looks: LooksTaken = {}): void {
    this.#by.set(teller, {
      tasks: new Map(all.map(told => [told.task, told])),
      ferrets: new Map((looks.ferrets ?? []).map(told => [told.ferret, told])),
    });
    if (looks.asleep !== undefined) this.#asleep = looks.asleep;
  }

  of(task: string): LeadTold | undefined {
    return latest([...this.#by.values()].map(named => named.tasks.get(task)));
  }

  about(ferret: string): FerretTold | undefined {
    return latest([...this.#by.values()].map(named => named.ferrets.get(ferret)));
  }

  asleep(): readonly Asleep[] {
    return this.#asleep;
  }
}
