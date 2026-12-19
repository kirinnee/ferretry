/**
 * THE TASKS OF ONE TOPIC (`GET /v1/board/topics/:ask`): every task whose EFFECTIVE topic is the ask, the tree a topic holds, each as the
 * same view the board reads (stage, lane, badges). The topic page draws its Tasks tab from it. The answer is read-only and bounded:
 * `more` says the topic holds more tasks than it lists.
 */

import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { CardViewSchema } from './wire.ts';

/** The most tasks one read of a topic lists (a topic holds a handful of trees; past this the page says so). */
export const MAX_TOPIC_TASKS = 200;

export const TopicTasksResponseSchema = z.strictObject({
  ask: AskIdSchema,
  tasks: z.array(CardViewSchema).max(MAX_TOPIC_TASKS),
  /** The topic holds more tasks than `tasks` lists. */
  more: z.boolean(),
});
export type TopicTasksResponse = z.infer<typeof TopicTasksResponseSchema>;

/**
 * The slots of the Agenda's topic page that Board fills, written out as the Agenda names them (`agenda/contract/slots.ts`: Board
 * imports nothing of Agenda's, and a test in Agenda pairs these names with its own).
 */
export const TOPIC_TASKS_SLOT = 'agenda.topic-tasks' as const;
export const TOPIC_HEALTH_SLOT = 'agenda.topic-health' as const;
