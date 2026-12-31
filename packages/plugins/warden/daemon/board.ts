import type { BoardApi } from '@ferretry/plugin-board/contract';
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
 * Today read ONE snapshot of the board (`sweepBoard`: every task with its derived activity). Board's `orphanedCards`
 * gives the same single snapshot narrowed to the open orphaned tasks (Board derives `activity: 'orphaned'`, so the task
 * drawn red on the board and the task the Warden reports stay the same tasks). It is read ONCE and never paged: a page-by-page read judges each page against a fresh
 * board, so a task that is picked up or becomes orphaned between two pages would be skipped or told twice. `focusOf`
 * is the task a resumed ferret carries on with. A read that throws is the sweep's
 * "board could not be read" (journalled, nothing reported or cleared).
 */
export function boardReader(board: BoardApi, facts: BoardReaderFacts): WardenBoardPort {
  return {
    read: async (told): Promise<WardenBoardRead> => {
      // Named before the read: the board judges with it, so a task whose lead was told is not called orphaned again.
      board.leadsTold?.('orphans', told);
      const { cards: tasks, stands } = await board.orphanedCards();
      return { views: tasks, ...(stands === undefined ? {} : { stands }) };
    },
    focusCard: async sessionId => {
      const focus = await board.focusOf(sessionId as Parameters<BoardApi['focusOf']>[0]);
      if (focus === undefined) return undefined;
      const jobs = await facts.jobsSection?.(sessionId).catch(() => undefined);
      return {
        task: focus.card,
        ...((await facts.isHelper(sessionId)) ? { subFerret: true } : {}),
        ...(jobs === undefined ? {} : { jobs }),
      };
    },
  };
}
