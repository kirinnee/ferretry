/**
 * THE BOARD'S FIND (B3, PLAN §6, §8): the board is read one PAGE at a time, never whole.
 *
 *   GET /v1/board/find           a page of tasks: one lane column of a project (`project` + `lane`), the live children of a
 *                                task (`parent`), or the tasks some ferrets own or hold (`ferrets`); `next` continues it.
 *   GET /v1/board/find?since=N   what changed after change `N`, in the same scope: the tasks as they are now and the ids
 *                                that are gone. The client rule: REPLACE a task by id, REMOVE any task that no longer
 *                                matches your query, DROP `gone`, keep `version` as the next `since`.
 *   GET /v1/board/counts         the header's numbers and each lane's count, over the board the filters scope.
 *   GET /v1/board/tasks/:id/history   a task's history behind a view's window, newest first.
 *
 * A page is 25 tasks by default and never more than 50. A task in a page carries its structural history and its newest
 * five events (`historyBefore` names the older child page). The answers say `tasks`, as every board answer does.
 */
import { z } from 'zod';
import { NonNegativeIntegerSchema, PositiveIntegerSchema } from '@ferretry/std';
import { LaneSetSchema, LaneCategorySchema } from './lanes.ts';
import { CardIdSchema, FerretRefSchema } from './refs.ts';
import { CardKindSchema } from './workflow.ts';
import {
  BoardActivityFilterSchema,
  BoardCountsSchema,
  BoardPrStateFilterSchema,
  BoardQuarantinedCardSchema,
  BoardStateFilterSchema,
  BoardVisibilityFilterSchema,
  CardEventSchema,
  CardViewSchema,
} from './wire.ts';
import { BoardProjectIdSchema } from './refs.ts';
import { LaneIdSchema } from './lanes.ts';

/** The tasks a page holds by default, and the most it may hold. */
export const DEFAULT_FIND_PAGE = 25;
export const MAX_FIND_PAGE = 50;
/** The most changes one delta answers; more than this is a `reset` (the client reads its pages again). */
export const MAX_FIND_DELTA = 200;
/** The most ferrets one `ferrets` scope names. */
export const MAX_FIND_FERRETS = 32;
/** The history events one child page holds at most. */
export const MAX_HISTORY_PAGE = 50;

const integer = (max: number) =>
  z
    .union([z.number(), z.string().regex(/^[0-9]{1,9}$/u)])
    .transform(value => Number(value))
    .pipe(z.number().int().min(0).max(max));

/**
 * The query of a Find, as the URL spells it. Exactly one SCOPE: a lane (`project` and `lane`), `parent`, or `ferrets`.
 * `since` turns the answer into a delta (then `lane`, `limit` and `cursor` are not used); a delta is scoped by whatever
 * of `project`, `parent`, `ferrets` and `visibility` is given.
 */
export const FindQuerySchema = z
  .strictObject({
    project: BoardProjectIdSchema.optional(),
    lane: LaneIdSchema.optional(),
    parent: CardIdSchema.optional(),
    /** A comma-separated list: tasks any of them owns or is assigned. */
    ferrets: z
      .string()
      .min(1)
      .max(MAX_FIND_FERRETS * 80)
      .transform(value => value.split(',').filter(each => each !== ''))
      .pipe(z.array(FerretRefSchema).min(1).max(MAX_FIND_FERRETS))
      .optional(),
    /** The board's Ferret filter: only tasks this ferret owns or holds (a filter of the page, not a scope like `ferrets`). */
    ferret: FerretRefSchema.optional(),
    state: BoardStateFilterSchema.default('open'),
    kind: CardKindSchema.optional(),
    prState: BoardPrStateFilterSchema.optional(),
    activity: BoardActivityFilterSchema.optional(),
    /** A lane page is public tasks (or private, never both); the other scopes default to every task (steps included). */
    visibility: BoardVisibilityFilterSchema.optional(),
    cursor: z.string().min(1).max(512).optional(),
    limit: integer(MAX_FIND_PAGE).pipe(z.number().min(1)).default(DEFAULT_FIND_PAGE),
    since: integer(Number.MAX_SAFE_INTEGER).optional(),
  })
  .superRefine((value, context) => {
    if (value.since !== undefined) return;
    const scopes = [value.lane !== undefined, value.parent !== undefined, value.ferrets !== undefined].filter(Boolean);
    if (scopes.length !== 1) {
      context.addIssue({ code: 'custom', message: 'name one scope: a lane (project and lane), parent, or ferrets' });
    }
    if (value.lane !== undefined && value.project === undefined) {
      context.addIssue({
        code: 'custom',
        message: 'a lane is a lane of one project: name the project',
        path: ['project'],
      });
    }
  });
export type FindQuery = z.infer<typeof FindQuerySchema>;
export type FindQueryInput = z.input<typeof FindQuerySchema>;

/** One page of tasks. `laneSet`/`category` are the lane scope's own; `next` is `null` on the last page. */
export const FindPageSchema = z.strictObject({
  v: z.literal(1),
  tasks: z.array(CardViewSchema),
  next: z.string().min(1).nullable(),
  /** The board's change counter read BEFORE the rows: a delta `since` it can never miss a write. */
  version: NonNegativeIntegerSchema,
  category: LaneCategorySchema.nullable(),
  laneSet: LaneSetSchema.nullable(),
});
export type FindPage = z.infer<typeof FindPageSchema>;

/** What changed after `since`: `reset` says the client must read its pages again (and `tasks` is then empty). */
export const FindDeltaSchema = z.strictObject({
  v: z.literal(1),
  tasks: z.array(CardViewSchema),
  gone: z.array(CardIdSchema),
  reset: z.boolean(),
  version: NonNegativeIntegerSchema,
});
export type FindDelta = z.infer<typeof FindDeltaSchema>;

/** The header's counts, and how many tasks each lane of each project holds (public, not dropped). */
export const BoardCountsResponseSchema = z.strictObject({
  counts: BoardCountsSchema,
  lanes: z.record(z.string(), z.record(z.string(), NonNegativeIntegerSchema)),
  /** Of each stored lane's count, how many are snoozed old tasks (read as Parked, still stored there). Absent: none. */
  snoozed: z.record(z.string(), z.record(z.string(), NonNegativeIntegerSchema)).optional(),
  /** Of each stored lane, how many DROPPED tasks it holds (`lanes` leaves them out); each reads as Done. Absent: none. */
  dropped: z.record(z.string(), z.record(z.string(), NonNegativeIntegerSchema)).optional(),
  version: NonNegativeIntegerSchema,
  quarantined: z.array(BoardQuarantinedCardSchema).default([]),
});
export type BoardCountsResponse = z.infer<typeof BoardCountsResponseSchema>;

/** The query of the counts: the same scope fields as a Find, no page. */
export const CountsQuerySchema = z.strictObject({
  project: BoardProjectIdSchema.optional(),
  state: BoardStateFilterSchema.default('open'),
  kind: CardKindSchema.optional(),
  prState: BoardPrStateFilterSchema.optional(),
  activity: BoardActivityFilterSchema.optional(),
  visibility: BoardVisibilityFilterSchema.optional(),
  ferret: FerretRefSchema.optional(),
});
export type CountsQuery = z.infer<typeof CountsQuerySchema>;

/** The query of a task's history child page. */
export const HistoryQuerySchema = z.strictObject({
  before: integer(Number.MAX_SAFE_INTEGER).pipe(z.number().min(1)).optional(),
  limit: integer(MAX_HISTORY_PAGE).pipe(z.number().min(1)).default(MAX_HISTORY_PAGE),
});
export type HistoryQuery = z.infer<typeof HistoryQuerySchema>;

/** A page of a task's history, newest first; `before` is the cursor of the page after it (`null` on the last). */
export const HistoryPageSchema = z.strictObject({
  events: z.array(CardEventSchema),
  before: PositiveIntegerSchema.nullable(),
});
export type HistoryPage = z.infer<typeof HistoryPageSchema>;
