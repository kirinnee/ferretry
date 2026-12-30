/**
 * TWO TASKS ABOUT ONE THING BECOME ONE (`fy task merge F8 --into F2`, docs/board.md § Merging tasks). The old task ends as a dropped one and
 * stays whole under its number; the other one shows what came with it. Nothing of a yes is carried over. For 30 days it can be taken back.
 */
import { z } from 'zod';
import { BoardInstantSchema, CardIdSchema } from './refs.ts';

/** The most tasks one merge takes. */
export const MAX_MERGED_AT_ONCE = 20;
/** The most letters of the reason: it is read whole beside the old number. */
export const MAX_MERGE_WHY = 400;
/** How long a merge can be taken back. */
export const MERGE_UNDO_DAYS = 30;

const why = z.string().trim().min(1).max(MAX_MERGE_WHY);

/** `POST /v1/board/tasks/:taskId/merge`: these tasks go into the one the path names. */
export const TaskMergeRequestSchema = z.strictObject({
  from: z.array(CardIdSchema).min(1).max(MAX_MERGED_AT_ONCE),
  why,
});
export type TaskMergeRequest = z.infer<typeof TaskMergeRequestSchema>;

/** `POST /v1/board/tasks/:taskId/merge/undo`: the merge that took the task of the path is taken back. */
export const TaskMergeUndoRequestSchema = z.strictObject({ why: why.optional() });
export type TaskMergeUndoRequest = z.infer<typeof TaskMergeUndoRequestSchema>;

/** What a merge, or its undo, came to: the task that goes on, the ones that went into it (or came out of it), and in sentences what did not go along. */
export const TaskMergeResponseSchema = z.object({
  into: CardIdSchema,
  tasks: z.array(CardIdSchema).min(1),
  left: z.array(z.string().min(1)),
});
export type TaskMergeResponse = z.infer<typeof TaskMergeResponseSchema>;

/** On a task that was merged into another one: where it is now, which is the END of the way when that one was merged on. */
export const JoinedIntoSchema = z.object({
  id: CardIdSchema,
  title: z.string(),
  /** The task it was merged into itself, when that one went on into another. */
  first: CardIdSchema.optional(),
  /** The name of who did it, as it was then. */
  by: z.string().min(1),
  at: BoardInstantSchema,
  why: z.string().min(1),
  /** Until when it can be taken back. */
  until: BoardInstantSchema,
});
export type JoinedInto = z.infer<typeof JoinedIntoSchema>;

/** One pull request that came with a merged task and had ended before: it is told, and never moves the task it came to. */
const EndedPrSchema = z.object({
  url: z.string().min(1),
  number: z.number().int().positive(),
  state: z.enum(['merged', 'closed']),
});

/** On the task that goes on: one entry for each task that was merged into it. */
export const JoinedFromSchema = z.object({
  id: CardIdSchema,
  title: z.string(),
  brief: z.string(),
  /** The words it was made from, and where they were said. They are not words about the task they came to. */
  ask: z.object({ text: z.string(), source: z.string() }),
  by: z.string().min(1),
  at: BoardInstantSchema,
  why: z.string().min(1),
  until: BoardInstantSchema,
  /** Its branch, when the other task keeps one of its own. */
  branch: z.string().min(1).optional(),
  ended: z.array(EndedPrSchema),
});
export type JoinedFrom = z.infer<typeof JoinedFromSchema>;

/** Reads the answer of a merge and of its undo. */
export const readTaskMerge = (raw: unknown): TaskMergeResponse => TaskMergeResponseSchema.parse(raw);
