/**
 * THE BOARD'S PROJECT-WIDE HISTORY (E20b): what happened to tasks across a whole project, newest first, a page at a time,
 * optionally only the tasks of one topic. It is the agenda's Log and a topic page's Log tab.
 *
 *   GET /v1/board/history   `project` (default: every project the caller may read), `topic` (an ask: `A12` or `^A12`: the
 *                           tasks whose EFFECTIVE topic it is, the top task that carries it and everything below it),
 *                           `before` (the `next` of the page before), `limit` (1..50, 25 by default).
 *
 * Only public, unarchived tasks and only STRUCTURAL events (created, moved, reopened, linked, assigned, blocked…) are read:
 * never a private step, never the pile of notes. `GET /v1/board/tasks/:taskId/history` is one task's own history, and is
 * not this.
 */
import { stripAskReferenceSigil } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { AskIdTextSchema, BoardInstantSchema, BoardProjectIdSchema, CardIdSchema } from './refs.ts';
import { CardEventSchema } from './wire.ts';

/** The entries a page holds by default, and the most it may hold. */
export const DEFAULT_PROJECT_HISTORY_PAGE = 25;
export const MAX_PROJECT_HISTORY_PAGE = 50;

/** The most a cursor may spell: it names an instant, a task id and a sequence number, and the listing it belongs to. */
const MAX_CURSOR = 512;

const limitOf = z
  .union([z.number(), z.string().regex(/^[0-9]{1,9}$/u)])
  .transform(value => Number(value))
  .pipe(z.number().int().min(1).max(MAX_PROJECT_HISTORY_PAGE));

/** The query of the project-wide history, as the URL spells it. */
export const ProjectHistoryQuerySchema = z.strictObject({
  project: BoardProjectIdSchema.optional(),
  /** An ask, as a person writes it (`A12`, `^A12`); the query carries its id. */
  topic: z
    .string()
    .min(1)
    .max(32)
    .transform(value => stripAskReferenceSigil(value))
    .pipe(AskIdTextSchema)
    .optional(),
  before: z.string().min(1).max(MAX_CURSOR).optional(),
  limit: limitOf.default(DEFAULT_PROJECT_HISTORY_PAGE),
});
export type ProjectHistoryQuery = z.infer<typeof ProjectHistoryQuerySchema>;
export type ProjectHistoryQueryInput = z.input<typeof ProjectHistoryQuerySchema>;

/** One thing that happened to one task. */
export const ProjectHistoryEntrySchema = z.strictObject({
  task: CardIdSchema,
  title: z.string(),
  at: BoardInstantSchema,
  event: CardEventSchema,
  /** The event in words, the one spelling every surface uses (`describeTaskEvent`): a lane or a ferret reads by its id. */
  text: z.string(),
});
export type ProjectHistoryEntry = z.infer<typeof ProjectHistoryEntrySchema>;

/** A page of the project-wide history, newest first; `next` is the cursor of the page after it (`null` on the last). */
export const ProjectHistoryPageSchema = z.strictObject({
  v: z.literal(1),
  entries: z.array(ProjectHistoryEntrySchema),
  next: z.string().min(1).max(MAX_CURSOR).nullable(),
});
export type ProjectHistoryPage = z.infer<typeof ProjectHistoryPageSchema>;
