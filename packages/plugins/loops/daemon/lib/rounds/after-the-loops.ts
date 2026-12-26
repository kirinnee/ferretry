/**
 * WHAT IS DONE FOR EVERY LOOP AFTER IT DECIDED, at each look: what it decided is told (`outbox-delivery.ts`), the ferrets of the loops that
 * ended are stopped once more (`run-family.ts`: a stop that failed, a restart in between), and those that are gone are crossed off. The
 * Board counts the ferrets of loops by what is NOT crossed off, and it reads a full list as "I do not know how many places are free".
 */
import type { RoundStore } from '../round-store.ts';
import type { OutboxDelivery } from './outbox-delivery.ts';
import type { RoundFerrets } from './ports.ts';
import type { RunFamily } from './run-family.ts';

export interface AfterTheLoopsDeps {
  readonly delivery: Pick<OutboxDelivery, 'deliverAll'>;
  readonly family: Pick<RunFamily, 'look'>;
  readonly rounds: Pick<RoundStore, 'rolesOfEndedRuns' | 'roleEnded'>;
  readonly ferrets: Pick<RoundFerrets, 'standing' | 'leadStanding'>;
  readonly nowMs: () => number;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

/** Its record says it ended, or it has none and every record is read: right after a start one that is not loaded yet only looks gone. */
const isOver = async (ferrets: AfterTheLoopsDeps['ferrets'], ferret: string): Promise<boolean> => {
  const standing = await ferrets.standing(ferret);
  return standing === 'ended' || (standing === 'gone' && (await ferrets.leadStanding(ferret)) === 'gone');
};

/**
 * The most ferrets one look crosses off: the first look after a long time off never holds the next one back. Those that live are not
 * counted: many that somebody woke again would else keep every later one on the list for ever.
 */
const CROSSED_OFF_AT_ONCE = 50;

export const lookAfterTheLoops = async (deps: AfterTheLoopsDeps): Promise<void> => {
  // Beside each other: a helper that is slow to stop never makes the lead wait for the news.
  const stops = deps.family.look();
  await deps.delivery.deliverAll();
  await stops;
  let crossedOff = 0;
  for (const role of await deps.rounds.rolesOfEndedRuns()) {
    if (crossedOff === CROSSED_OFF_AT_ONCE) break;
    try {
      if (!(await isOver(deps.ferrets, role.ferret))) continue;
      await deps.rounds.roleEnded(role.task, role.round, role.ferret, deps.nowMs());
      crossedOff += 1;
    } catch (error) {
      deps.warn('a ferret of a loop that ended could not be crossed off', { task: role.task, error: String(error) });
    }
  }
};
