import type { BoardApi, LaneSet } from '@ferretry/plugin-board/contract';
import type { WardenBoardPort, WardenBoardRead } from './lib/index.ts';

/** What the reader needs beyond Board's contract: whether a ferret was started by another ferret (a helper). */
export interface BoardReaderFacts {
  readonly isHelper: (ferret: string) => Promise<boolean>;
  /** The "Your jobs" section for a ferret about to be started again (`keptJobsSection`); total, so a keeper that cannot answer adds nothing. */
  readonly jobsSection?: (ferret: string) => Promise<string | undefined>;
}

/**
 * The project boards as the sweep reads them, through Board's contract (an optional `uses`: Board off, no port).
 *
 * Today read ONE snapshot of the board (`sweepBoard`: every task with its derived activity, every board's lanes).
 * Board's `orphanedCards` gives the same single snapshot narrowed to the open orphaned tasks (Board derives
 * `activity: 'orphaned'`, so the task drawn red on the board and the task the Warden reports stay the same tasks), and
 * the lanes that name them. It is read ONCE and never paged: a page-by-page read judges each page against a fresh
 * board, so a task that is picked up or becomes orphaned between two pages would be skipped or told twice. `focusOf`
 * is the task a resumed ferret carries on with, with the lanes of its own board. A read that throws is the sweep's
 * "board could not be read" (journalled, nothing reported or cleared).
 */
export function boardReader(board: BoardApi, facts: BoardReaderFacts): WardenBoardPort {
  return {
    read: async (): Promise<WardenBoardRead> => {
      const { cards: tasks, laneSets } = await board.orphanedCards();
      return { views: tasks, laneSets: new Map(laneSets.map((laneSet: LaneSet) => [laneSet.projectId, laneSet])) };
    },
    focusCard: async sessionId => {
      const focus = await board.focusOf(sessionId as Parameters<BoardApi['focusOf']>[0]);
      if (focus === undefined) return undefined;
      const jobs = await facts.jobsSection?.(sessionId).catch(() => undefined);
      return {
        task: focus.card,
        laneSet: focus.laneSet,
        ...((await facts.isHelper(sessionId)) ? { subFerret: true } : {}),
        ...(jobs === undefined ? {} : { jobs }),
      };
    },
  };
}
