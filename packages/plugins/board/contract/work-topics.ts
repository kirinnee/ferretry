/**
 * TOPICS ON THE BOARD (Work 5.0, wiring E7b): what `GET /v1/board/topics/:ask`, `POST /v1/board/topics/:ask/move` and
 * `GET /v1/board/work/decisions` say, and the one sentence a split is asked in.
 *
 * A topic is E7a's object in Asks (an ask of kind `topic`; its id is the topic id). The board owns only the tasks that hang on it:
 * the TOP tasks that name the topic in `work.topic`, and every task below them. Nothing here is stored: the tree, the to-do
 * list and the ranking are all drawn from the tasks on every read.
 */
import { z } from 'zod';
import { AskIdTextSchema as AskIdSchema, BoardInstantSchema, CardIdSchema } from './refs.ts';
import { WorkKindSchema } from './work/kinds.ts';
import { WorkLaneIdSchema } from './work-lanes.ts';

/** The options of a split agenda: the owner's yes, and the way to say not now. */
export const SPLIT_YES = 'split';
export const SPLIT_NOT_NOW = 'not-now';

/** The most tasks one split moves, and one topic read lists (a bound, so a read costs the same on any topic). */
export const MAX_SPLIT_TASKS = 50;
export const MAX_TOPIC_TASKS = 400;

const TITLE_PART = 80;

/**
 * The title of the agenda that asks for a split: `Split <x> into <new title>?`. ONE function, so the CLI that raises it and the
 * route that checks the owner's yes read the same words: the route re-derives the title from the two topics and refuses an
 * agenda that asks about anything else. Each name is clipped to {@link TITLE_PART} characters, so the title always fits an agenda's.
 */
export const splitAgendaTitle = (topicTitle: string, newTitle: string): string => {
  const clip = (text: string): string => {
    const one = text.replace(/\s+/gu, ' ').trim();
    // By code point, never by UTF-16 unit: a cut inside a surrogate pair is no well-formed title, and Asks refuses it.
    const points = [...one];
    return points.length <= TITLE_PART
      ? one
      : `${points
          .slice(0, TITLE_PART - 1)
          .join('')
          .trimEnd()}…`;
  };
  return `Split ${clip(topicTitle)} into ${clip(newTitle)}?`;
};

// ─── the tree ─────────────────────────────────────────────────────────────────────────────────────────────────

/** What a task still waits on, in a word the owner reads: a task (`&F3`), or the world (a decision, a person). */
export const WaitSchema = z.strictObject({
  kind: z.string().min(1).max(48),
  /** The task it waits for, when it waits for one. */
  on: CardIdSchema.optional(),
  /** The words that say what it waits for, when the block carries any. */
  note: z.string().max(500).optional(),
});
export type Wait = z.infer<typeof WaitSchema>;

/** One task of the topic's tree: the facts a surface paints, never the whole task. */
export const TopicTaskSchema = z.strictObject({
  id: CardIdSchema,
  title: z.string(),
  parent: CardIdSchema.nullable(),
  lane: WorkLaneIdSchema,
  /** The stage the task is at; `null` for a task that has no `work` block (it reads as its lane says). */
  stage: z.string().nullable(),
  /** What the task is (find-out, make, act, watch); `null` for a task that has no `work` block. */
  kind: WorkKindSchema.nullable(),
  /** The ferret that owns it, and the one it is assigned to. */
  owner: z.string(),
  assignee: z.string().nullable(),
  /** Whether the task still counts: not finished, not dropped. */
  open: z.boolean(),
  waits: z.array(WaitSchema),
  /** Its children's ids, in id order. */
  children: z.array(CardIdSchema),
});
export type TopicTask = z.infer<typeof TopicTaskSchema>;

/** One line of the live to-do list: an OPEN task, drawn from the tasks and never written. */
export const TodoItemSchema = z.strictObject({
  id: CardIdSchema,
  title: z.string(),
  stage: z.string().nullable(),
  lane: WorkLaneIdSchema,
  who: z.string().nullable(),
  waits: z.array(WaitSchema),
});
export type TodoItem = z.infer<typeof TodoItemSchema>;

export const TopicTreeResponseSchema = z.strictObject({
  topic: z.strictObject({
    id: AskIdSchema,
    title: z.string(),
    state: z.enum(['open', 'archived']),
    lead: z.string().optional(),
  }),
  /** The top tasks of the topic, in id order; each one's `children` name the tasks below it (all of them are in `tasks`). */
  top: z.array(CardIdSchema),
  tasks: z.array(TopicTaskSchema),
  /** How many tasks sit in each lane. */
  lanes: z.record(z.string(), z.number().int().nonnegative()),
  counts: z.strictObject({
    total: z.number().int().nonnegative(),
    open: z.number().int().nonnegative(),
    closed: z.number().int().nonnegative(),
  }),
  todo: z.array(TodoItemSchema),
  /** More tasks hang on the topic than {@link MAX_TOPIC_TASKS}: the list is cut, and says so. */
  truncated: z.boolean(),
});
export type TopicTreeResponse = z.infer<typeof TopicTreeResponseSchema>;

// ─── a split ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Moves top tasks from the topic in the path onto `to`, a topic made for them. `agenda` is the agenda whose owner yes allows it
 * (`splitAgendaTitle`, a choice answered `split`); only the owner may leave it out.
 */
export const TopicMoveRequestSchema = z.strictObject({
  to: AskIdSchema,
  tasks: z
    .array(CardIdSchema)
    .min(1)
    .max(MAX_SPLIT_TASKS)
    .refine(ids => new Set(ids).size === ids.length, 'a task is named once'),
  agenda: AskIdSchema.optional(),
});
export type TopicMoveRequest = z.infer<typeof TopicMoveRequestSchema>;

export const TopicMoveResponseSchema = z.strictObject({
  from: AskIdSchema,
  to: AskIdSchema,
  /** The tasks this call moved, and the ones that were already on `to` (a repeat of the same split moves nothing twice). */
  moved: z.array(CardIdSchema),
  already: z.array(CardIdSchema),
});
export type TopicMoveResponse = z.infer<typeof TopicMoveResponseSchema>;

// ─── ranked decisions ─────────────────────────────────────────────────────────────────────────────────────────

/** The agenda an owner decision is asked in, when one names the task. */
export const DecisionAskSchema = z.strictObject({
  id: AskIdSchema,
  title: z.string(),
  topic: AskIdSchema,
  urgency: z.number().int().min(0).max(3),
  at: BoardInstantSchema.optional(),
});
export type DecisionAsk = z.infer<typeof DecisionAskSchema>;

export const RankedDecisionSchema = z.strictObject({
  /** The decision's identity: `ask:<agenda>`, else `<task>:<kind>`. */
  key: z.string().min(1),
  kind: z.string().min(1),
  ask: DecisionAskSchema.nullable(),
  /** The tasks whose own block it is, and every task that cannot move until it is answered (the first are among the second). */
  blocked: z.array(CardIdSchema),
  frees: z.array(CardIdSchema),
  /** The weight of what it frees: higher first. */
  weight: z.number().int().nonnegative(),
});
export type RankedDecisionView = z.infer<typeof RankedDecisionSchema>;

export const DecisionsResponseSchema = z.strictObject({
  decisions: z.array(RankedDecisionSchema),
  /** The topic the list was narrowed to, when `?topic=` named one. */
  topic: AskIdSchema.optional(),
});
export type DecisionsResponse = z.infer<typeof DecisionsResponseSchema>;

export const readTopicTree = (raw: unknown): TopicTreeResponse => TopicTreeResponseSchema.parse(raw);
export const readTopicMove = (raw: unknown): TopicMoveResponse => TopicMoveResponseSchema.parse(raw);
export const readDecisions = (raw: unknown): DecisionsResponse => DecisionsResponseSchema.parse(raw);

// The two slot names the topic page's Tasks and health panels fill (E16): re-exported here so the contract barrel stays at its declared size.
export * from './topic-slots.ts';
