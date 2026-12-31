import type { LeadTold } from '../../../contract/index.ts';
import type { LeadToldReader } from './ports.ts';

/**
 * WHAT THE LEAD OF A TASK WAS TOLD, as the Board holds it in memory: a reason for a task to stand (`why-stands.ts`). Whoever tells
 * leads names, before it looks at the board, everything it still remembers, so a restart loses nothing and what it names no more is
 * over. Two tellers never take each other's word away; of two words about one task the later one counts.
 */
export class LeadsTold implements LeadToldReader {
  readonly #by = new Map<string, ReadonlyMap<string, LeadTold>>();

  /** Everything `teller` has told and still remembers, in the place of what it named before. */
  tell(teller: string, all: readonly LeadTold[]): void {
    this.#by.set(teller, new Map(all.map(told => [told.task, told])));
  }

  of(task: string): LeadTold | undefined {
    let last: LeadTold | undefined;
    for (const told of this.#by.values()) {
      const next = told.get(task);
      if (next !== undefined && (last === undefined || Date.parse(next.at) > Date.parse(last.at))) last = next;
    }
    return last;
  }
}
