/**
 * THE WATCHES OF ONE TOPIC (Work E16): which tasks of the topic are watches (Board's route, `GET /v1/board/topics/:ask`), and each
 * one's stored watch (Loops' own, `GET /v1/watches/:task`). A watch task that has no stored watch yet says so; a watch that cannot
 * be read says that, and the others still show. Plain values out: the panel only draws them.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { type WatchRow, WatchRowSchema } from '../../contract/index.ts';

const TOPIC_TASKS = 'GET /v1/board/topics/:ask';
const WATCH_ONE = 'GET /v1/watches/:task';

type Client = Pick<PluginClient, 'call'>;

/** What this tab reads of a task: its id, its title and its kind. Board's own schema checks the rest; a field it adds is not Loops' to refuse. */
const TopicTasksReadSchema = z.object({
  tasks: z.array(
    z.looseObject({ id: z.string(), title: z.string(), work: z.looseObject({ kind: z.string() }).optional() }),
  ),
});
type TaskFace = { readonly id: string; readonly title: string };

export type TopicWatch =
  | { readonly kind: 'running'; readonly task: TaskFace; readonly watch: WatchRow }
  | { readonly kind: 'unstarted'; readonly task: TaskFace }
  | { readonly kind: 'unreadable'; readonly task: TaskFace };

const statusOf = (failure: unknown): number | undefined =>
  typeof failure === 'object' && failure !== null && typeof (failure as { status?: unknown }).status === 'number'
    ? (failure as { status: number }).status
    : undefined;

const watchOf = async (client: Client, task: TaskFace): Promise<TopicWatch> => {
  try {
    return {
      kind: 'running',
      task,
      watch: WatchRowSchema.parse(await client.call(WATCH_ONE, { params: { task: task.id } })),
    };
  } catch (failure) {
    return statusOf(failure) === 404 ? { kind: 'unstarted', task } : { kind: 'unreadable', task };
  }
};

/** Every watch task of the topic with its watch, in task id order. A failed read of the topic's tasks throws. */
export const readTopicWatches = async (client: Client, ask: string): Promise<readonly TopicWatch[]> => {
  const read = TopicTasksReadSchema.parse(await client.call(TOPIC_TASKS, { params: { ask } }));
  const watches = read.tasks.filter(task => task.work?.kind === 'watch').sort((a, b) => a.id.localeCompare(b.id));
  return await Promise.all(watches.map(task => watchOf(client, { id: task.id, title: task.title })));
};

const SINCE_LABEL = 'since';

/** "checked 120 times, all quiet since 9:02 AM": the quiet summary a watch gives, from its counters alone. */
export const quietLine = (watch: WatchRow, pacific: (instant: string) => string): string => {
  const { checks, wakes, quietRun, quietSince } = watch.stats;
  if (checks === 0) return 'Not checked yet.';
  const base = `Checked ${checks} ${checks === 1 ? 'time' : 'times'}, ${wakes} ${wakes === 1 ? 'wake' : 'wakes'}.`;
  if (quietRun === 0 || quietSince === undefined) return base;
  return `${base} ${quietRun} quiet in a row ${SINCE_LABEL} ${pacific(quietSince)}.`;
};
