/**
 * The slots of the Agenda's topic page that Board fills, written out as the Agenda names them (`agenda/contract/slots.ts`: Board
 * imports nothing of Agenda's, and a test in Agenda pairs these names with its own). What they draw is read from the topic's tree
 * (`GET /v1/board/topics/:ask`, `contract/work-topics.ts`): this plugin owns no topic route of its own.
 */

export const TOPIC_TASKS_SLOT = 'agenda.topic-tasks' as const;
export const TOPIC_HEALTH_SLOT = 'agenda.topic-health' as const;
