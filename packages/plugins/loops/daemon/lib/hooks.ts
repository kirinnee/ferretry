/**
 * What Loops contributes to the hooks other plugins declare: who works on a task and what is open on it (`board.course`), the board
 * scheduler's orders for a make task's rounds (`board.work-dispatch`), where each task's loop is now for the cards
 * (`board.loop-now`), who repairs the small notes of a result (`board.result-repair`), what a task on a loop shows beside its own words (`places`), and what still runs on a topic from Loops' side
 * (`topic.activity:loops`). One place, so a new hook is one entry here and `index.ts` only passes the parts.
 */
import type { RoundRunRow } from '../../contract/index.ts';
import type { LoopNowSource, ResultRepairTaker } from '@ferretry/plugin-board/contract';
import { courseSource } from './course-source.ts';
import { placesSource } from './places-source.ts';
import type { RoundStore } from './round-store.ts';
import { roundRolesSource, type RuntimeHere } from './rounds/round-roles-source.ts';
import { workDispatchTaker } from './rounds/work-dispatch-taker.ts';

export function buildHooks(input: {
  readonly rounds: Pick<RoundStore, 'unendedRoles' | 'latestRoundMeta'>;
  readonly runs: { get(task: string): Promise<RoundRunRow | undefined>; active(): Promise<readonly RoundRunRow[]> };
  readonly stopRun: (run: RoundRunRow, reason: string) => Promise<void>;
  /** Where each task's loop is now, and who takes "Repair them all" on its results. */
  readonly rebuild: { readonly now: LoopNowSource; readonly repair: ResultRepairTaker };
  /** The ids of the tasks whose watch is active. */
  readonly activeWatches: () => Promise<readonly string[]>;
  /** The machine's runtimes; it throws when they cannot be read. */
  readonly runtimes?: () => Promise<readonly RuntimeHere[]>;
}) {
  return {
    'board.course': () => [{ id: 'loops', item: courseSource(input.rounds, input.activeWatches, input.runs) }],
    'board.round-roles': () => [{ id: 'loops', item: roundRolesSource(input.rounds, input.runtimes) }],
    'board.work-dispatch': () => [
      {
        id: 'loops',
        item: workDispatchTaker({
          get: async task => await input.runs.get(task),
          stopRun: input.stopRun,
        }),
      },
    ],
    'board.loop-now': () => [{ id: 'loops', item: input.rebuild.now }],
    'board.result-repair': () => [{ id: 'loops', item: input.rebuild.repair }],
    places: () => [{ id: 'loops', item: placesSource(input.runs) }],
    // What still runs on a topic, from Loops' side: the tasks whose watch is active (Asks reads it before archiving a topic).
    'topic.activity:loops': { active: input.activeWatches },
  };
}
