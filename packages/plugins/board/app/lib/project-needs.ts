/**
 * WHAT A PROJECT'S "NEEDS YOU" STRIP COUNTS FROM THE BOARD, pure: the tasks waiting on the owner (the to-test lane) plus the
 * owner's open asks of this project's ferrets that no such task already stands for, so an ask counts once. Every answer is
 * one of four (ready, failed, hidden, loading): a read that failed is never "nothing".
 */
import { AskListSnapshotSchema } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import type { TaskView } from '../../contract/index.ts';

/** One open ask on the owner's turn: the ferret that raised it and its id (`A3`). */
export interface OwnerAsk {
  readonly ferret: string;
  readonly id: string;
}

/**
 * The open asks of one ferret that wait on the owner, from its agenda (`GET /v1/ferrets/:ferretId/agenda`, the read the task
 * page already makes): not one in discussion with its ferret, not a snoozed or replied one, and not a notice.
 */
export const ownerAsksOf = (ferret: string, snapshot: unknown): readonly OwnerAsk[] =>
  AskListSnapshotSchema.parse(snapshot).items.flatMap(item =>
    item.waitingOn === undefined && item.parked === undefined && item.kind !== 'info' ? [{ ferret, id: item.id }] : [],
  );

/** The ferrets a roster says work in `project` (a roster row carries the project it was started in, when it has one). */
export const projectFerretIds = (roster: unknown, project: string): ReadonlySet<string> =>
  new Set(
    z
      .array(z.looseObject({ id: z.string().min(1), projectId: z.string().optional() }))
      .parse(roster)
      .filter(row => row.projectId === project)
      .map(row => row.id),
  );

const keyOf = (ask: OwnerAsk): string => `${ask.ferret}/${ask.id}`;

/** The asks the given tasks already stand for (each task names its open asks), so the strip does not count them twice. */
export const standingFor = (tasks: readonly TaskView[]): ReadonlySet<string> =>
  new Set(tasks.flatMap(task => task.openAsks.map(ask => keyOf({ ferret: ask.ferret, id: ask.id }))));

/** The asks left once those a counted task already stands for are taken out: an ask counts once. */
export const withoutStanding = (asks: readonly OwnerAsk[], standing: ReadonlySet<string>): readonly OwnerAsk[] =>
  asks.filter(ask => !standing.has(keyOf(ask)));

/** What one half of the count knows: it read (and how many), it could not, or it has not yet. */
export type Part<Value> =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly value: Value }
  | { readonly status: 'failed'; readonly last?: Value }
  | { readonly status: 'off' };

export interface NeedAddresses {
  /** Where a single waiting task opens. */
  readonly task: (id: string) => string;
  /** Where a single ask opens. */
  readonly ask: (ask: OwnerAsk) => string;
  /** The Agenda page: where several asks open (it has no project filter, so this is the plain Agenda). */
  readonly agenda: string;
  /** This project's board, on the lane of waiting tasks: where several tasks (and no ask) open. */
  readonly lane: string;
}

export interface WaitingTasks {
  readonly total: number;
  /** The first waiting task's id, when there is one. */
  readonly first: string | undefined;
}

export type BoardNeed =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly need: { readonly count: number; readonly to: string } }
  | { readonly state: 'failed'; readonly last?: { readonly count: number; readonly to: string } }
  | { readonly state: 'hidden' };

const needOf = (tasks: WaitingTasks, extra: readonly OwnerAsk[], to: NeedAddresses) => {
  const count = tasks.total + extra.length;
  const only = extra[0];
  const destination =
    count === 1 && tasks.total === 1 && tasks.first !== undefined
      ? to.task(tasks.first)
      : count === 1 && only !== undefined
        ? to.ask(only)
        : extra.length > 0
          ? to.agenda
          : to.lane;
  return { count, to: destination };
};

/** The board half has no `off`: the board is read, or it failed, or it has not answered. */
type BoardPart = Exclude<Part<WaitingTasks>, { readonly status: 'off' }>;

/**
 * The strip's reading for asks from its two parts. `extra` is `off` when this device may not read the Agenda (or it is not
 * there), which leaves the tasks alone and is not a failure. Loading until both answered; failed if either failed, beside
 * the last it knew.
 */
export const boardNeed = (tasks: BoardPart, extra: Part<readonly OwnerAsk[]>, to: NeedAddresses): BoardNeed => {
  if (tasks.status === 'loading' || extra.status === 'loading') return { state: 'loading' };
  const now = tasks.status === 'ready' ? tasks.value : tasks.last;
  const asks = extra.status === 'ready' ? extra.value : extra.status === 'failed' ? extra.last : [];
  if (tasks.status === 'failed' || extra.status === 'failed') {
    const last = now === undefined || asks === undefined ? undefined : needOf(now, asks, to);
    return { state: 'failed', ...(last === undefined ? {} : { last }) };
  }
  return { state: 'ready', need: needOf(tasks.value, asks ?? [], to) };
};
