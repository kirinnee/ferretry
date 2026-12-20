/**
 * THE TASK HISTORY SOURCE OF THE LOG (Work wiring E20b): what happened to tasks, newest first, one page at a time, optionally only
 * the tasks of one topic. Board owns the read (`GET /v1/board/history`) and the words of each event (`text`); this half reads a page
 * of it through its own client, leniently (the Log is a view), and never imports Board. A machine without Board, or one that refuses,
 * simply has no task history.
 */

import { z } from 'zod';
import { type AgendaCall, agendaCall } from './agenda-call.ts';
import { BOARD_HISTORY } from './agenda-wire.ts';
import type { LogEntry } from './places-log.ts';

const HistoryPageSchema = z.object({
  entries: z.array(z.object({ task: z.string(), title: z.string(), at: z.string(), text: z.string() })),
  next: z.string().nullable(),
});
type HistoryPage = z.infer<typeof HistoryPageSchema>;

/** The tasks of a topic (`A12`), or every task the machine's board shows; `before` is the `next` of the page before. */
export interface TaskHistoryQuery {
  readonly topic?: string;
  readonly before?: string;
}

export const readTaskHistory = async (client: AgendaCall, query: TaskHistoryQuery): Promise<HistoryPage> =>
  HistoryPageSchema.parse(
    await agendaCall(client, BOARD_HISTORY, {
      query: {
        ...(query.topic === undefined ? {} : { topic: query.topic }),
        ...(query.before === undefined ? {} : { before: query.before }),
      },
    }),
  );

/** One history entry as a line of the Log: the task's title, what happened to it, when; it opens the task. */
export const taskEntry = (entry: HistoryPage['entries'][number], index: number): LogEntry => ({
  key: `task:${entry.task}:${entry.at}:${index}`,
  kind: 'task',
  at: entry.at,
  title: entry.title,
  detail: entry.text,
  card: entry.task,
});
