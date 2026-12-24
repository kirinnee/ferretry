/**
 * What Loops contributes to the hooks other plugins declare: the live roles of every round (`board.round-roles`), the board
 * scheduler's orders for a make task's rounds (`board.work-dispatch`), and what still runs on a topic from Loops' side
 * (`topic.activity:loops`). One place, so a new hook is one entry here and `index.ts` only passes the parts.
 */
import type { RoundRunRow } from '../../contract/index.ts';
import type { LoopStartSource } from '@ferretry/core-ferrets/contract';
import type { RoundMoneySource } from '@ferretry/plugin-board/contract';
import type { RoundStore } from './round-store.ts';
import { roundRolesSource } from './rounds/round-roles-source.ts';
import { workDispatchTaker } from './rounds/work-dispatch-taker.ts';

export function buildHooks(input: {
  readonly rounds: Pick<RoundStore, 'unendedRoles'>;
  readonly runs: { get(task: string): Promise<RoundRunRow | undefined> };
  readonly runner: { stopRun(run: RoundRunRow, reason: string): Promise<void> };
  /** The ids of the tasks whose watch is active. */
  readonly activeWatches: () => Promise<readonly string[]>;
  readonly money: LoopStartSource;
  readonly moneyView: RoundMoneySource;
}) {
  return {
    'loop.start:loops': input.money,
    'board.round-money:loops': input.moneyView,
    'board.round-roles': () => [{ id: 'loops', item: roundRolesSource(input.rounds) }],
    'board.work-dispatch': () => [
      {
        id: 'loops',
        item: workDispatchTaker({
          get: async task => await input.runs.get(task),
          stopRun: async (run, reason) => await input.runner.stopRun(run, reason),
        }),
      },
    ],
    // What still runs on a topic, from Loops' side: the tasks whose watch is active (Asks reads it before archiving a topic).
    'topic.activity:loops': { active: input.activeWatches },
  };
}
