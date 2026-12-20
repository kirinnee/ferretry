/**
 * WHAT A PROJECT'S "NEEDS YOU" STRIP SHOWS FROM THE BOARD, pure. The daemon counts it (`GET /v1/board/projects/:projectId/needs`:
 * the to-test tasks plus the owner's open asks no such task stands for, over every task and ask, never a page); this only
 * turns that answer into the strip's reading and the address a tap goes to. Every reading is one of four (ready, failed,
 * hidden, loading): a read that failed is never "nothing", and one the daemon refused is not a failure.
 */
import type { ProjectNeeds } from '../../contract/index.ts';

/** What the board half knows right now. */
export type NeedsAnswer =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly needs: ProjectNeeds }
  /** A read that failed (not a refusal): the last answer stays beside it, when there was one. */
  | { readonly status: 'failed'; readonly last?: ProjectNeeds }
  /** The daemon refused this device the read: nothing is shown, and nothing from before is kept. */
  | { readonly status: 'refused' };

export interface NeedAddresses {
  /** Where a single waiting task opens. */
  readonly task: (id: string) => string;
  /** Where a single ask opens. */
  readonly ask: (ferret: string, id: string) => string;
  /** The Agenda page: where several asks open (it has no project filter, so this is the plain Agenda). */
  readonly agenda: string;
  /** This project's board, on a lane of waiting tasks: where several tasks (and no ask) open. */
  readonly lane: (lane: string | undefined) => string;
}

export interface BoardNeedValue {
  readonly count: number;
  readonly to: string;
}

export type BoardNeed =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly need: BoardNeedValue }
  | { readonly state: 'failed'; readonly last?: BoardNeedValue }
  | { readonly state: 'hidden' };

const needOf = (needs: ProjectNeeds, to: NeedAddresses): BoardNeedValue => {
  const { goesTo } = needs;
  const destination =
    goesTo.kind === 'task'
      ? to.task(goesTo.id)
      : goesTo.kind === 'ask'
        ? to.ask(goesTo.ferret, goesTo.id)
        : goesTo.kind === 'asks'
          ? to.agenda
          : to.lane(goesTo.lane);
  return { count: needs.tasks + needs.asks, to: destination };
};

/** The strip's reading of one answer: plain values, so two equal answers read as equal readings. */
export const boardNeed = (answer: NeedsAnswer, to: NeedAddresses): BoardNeed => {
  switch (answer.status) {
    case 'loading':
      return { state: 'loading' };
    case 'refused':
      return { state: 'hidden' };
    case 'failed':
      return { state: 'failed', ...(answer.last === undefined ? {} : { last: needOf(answer.last, to) }) };
    case 'ready':
      return { state: 'ready', need: needOf(answer.needs, to) };
  }
};
