import type { SitrepLine } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import { isTake, type TaskView } from '../../../contract/index.ts';

/**
 * THE NEWEST NOTE A FERRET WROTE ON A TASK IT HOLDS, as the one `note` line of its sitrep (`sitrep.lines`; the Pack table's
 * "Last reported" reads it). Read from the `history` the held tasks already carry (the newest events of each), so it costs
 * no read of its own; a note older than that window is not seen, and the line is then simply absent. Only a note the ferret
 * itself wrote counts: the board's, the daemon's and the owner's notes on the same task are not what the ferret reported.
 * The text is the whole note: whoever shows it masks it before cutting it (the Pack table does).
 */
export function ownNoteLine(ferret: string, held: readonly TaskView[]): SitrepLine | undefined {
  let newest: SitrepLine | undefined;
  for (const task of held) {
    for (const event of task.history) {
      if (event.type !== 'note' || isTake(event) || event.actor.kind !== 'ferret' || event.actor.ferret !== ferret)
        continue;
      if (newest?.at !== undefined && Date.parse(event.at) <= Date.parse(newest.at)) continue;
      newest = { kind: 'note', text: event.text, at: event.at as Instant };
    }
  }
  return newest;
}
