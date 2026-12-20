/**
 * WHAT A PROJECT'S "NEEDS YOU" STRIP SHOWS FROM THE BOARD, pure. The daemon counts it (`GET /v1/board/projects/:projectId/needs`:
 * the to-test tasks and, apart, the owner's open asks no such task stands for); this adds the two up and turns them into the
 * strip's reading and the address a tap goes to. Asks count and link only where the Agenda screen is offered (its address
 * is given): without it the strip counts and links the tasks alone. Every reading is one of four (ready, failed,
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
  /** Where a single ask opens (`undefined`: no Agenda screen to open it on). */
  readonly ask: (ferret: string, id: string) => string | undefined;
  /** The Agenda page: where several asks open (it has no project filter, so this is the plain Agenda). `undefined`: Agenda is not offered. */
  readonly agenda: string | undefined;
  /** This project's board, on a lane of waiting tasks: where several tasks (and no ask) open. */
  readonly lane: (lane: string | undefined) => string;
}

interface BoardNeedValue {
  readonly count: number;
  readonly to: string;
}

export type BoardNeed =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly need: BoardNeedValue }
  | { readonly state: 'failed'; readonly last?: BoardNeedValue }
  | { readonly state: 'hidden' };

const needOf = (needs: ProjectNeeds, to: NeedAddresses): BoardNeedValue => {
  const { tasks } = needs;
  // Asks left out (a ferret caller), or no Agenda to open them on: the tasks alone.
  const asks = to.agenda === undefined ? null : needs.asks;
  const askCount = asks?.count ?? 0;
  const count = tasks.count + askCount;
  const onlyAsk = asks?.only;
  const destination =
    count === 1 && tasks.count === 1 && tasks.only !== undefined
      ? to.task(tasks.only)
      : count === 1 && onlyAsk !== undefined
        ? (to.ask(onlyAsk.ferret, onlyAsk.id) ?? to.agenda)
        : askCount > 0
          ? to.agenda
          : undefined;
  return { count, to: destination ?? to.lane(tasks.lane) };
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
