/**
 * THE WATCHES OF ONE TOPIC (Work E16): which tasks of the topic are watches (the board's own topic route, `GET /v1/board/topics/:ask`), and each
 * one's stored watch (Loops' own, `GET /v1/watches/:task`). A watch task that has no stored watch yet says so; a watch that cannot
 * be read says that, and the others still show. Plain values out: the panel only draws them.
 */

import { type EndpointsClient, endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { readTask, TopicTreeResponseSchema } from '@ferretry/plugin-board/contract';
import { type WatchCheckRow, WatchEndpoints, type WatchRow } from '../../contract/index.ts';

const TOPIC_TREE = 'GET /v1/board/topics/:ask';

type Client = Pick<PluginClient, 'call'>;

type TaskFace = { readonly id: string; readonly title: string };

export type TopicWatch =
  | { readonly kind: 'running'; readonly task: TaskFace; readonly watch: WatchRow }
  | { readonly kind: 'unstarted'; readonly task: TaskFace }
  | { readonly kind: 'unreadable'; readonly task: TaskFace };

const statusOf = (failure: unknown): number | undefined =>
  typeof failure === 'object' && failure !== null && typeof (failure as { status?: unknown }).status === 'number'
    ? (failure as { status: number }).status
    : undefined;

const watchOf = async (api: EndpointsClient<typeof WatchEndpoints>, task: TaskFace): Promise<TopicWatch> => {
  try {
    return { kind: 'running', task, watch: await api.watch({ params: { task: task.id } }) };
  } catch (failure) {
    return statusOf(failure) === 404 ? { kind: 'unstarted', task } : { kind: 'unreadable', task };
  }
};

/** Every watch task of the topic with its watch, in task id order. A failed read of the topic throws. */
export const readTopicWatches = async (client: Client, ask: string): Promise<readonly TopicWatch[]> => {
  const read = TopicTreeResponseSchema.parse(await client.call(TOPIC_TREE, { params: { ask } }));
  const watches = read.tasks
    .filter(task => task.kind === 'watch')
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  const api = endpointsClient(WatchEndpoints, client);
  return await Promise.all(watches.map(task => watchOf(api, { id: task.id, title: task.title })));
};

/**
 * The watch of one task for its own page: `none` where it has none, and `unreadable` only for a task that is a watch: any other task has nothing to say here. The
 * Board is asked what the task is only then.
 */
export const readTaskWatch = async (client: Client, task: string): Promise<WatchRow | 'none' | 'unreadable'> => {
  try {
    return await endpointsClient(WatchEndpoints, client).watch({ params: { task }, quiet: true });
  } catch (failure) {
    if (statusOf(failure) === 404) return 'none';
    const read = await client.call('GET /v1/board/tasks/:taskId', { params: { taskId: task }, quiet: true });
    return readTask(read).card.work.kind === 'watch' ? 'unreadable' : 'none';
  }
};

const SINCE_LABEL = 'since';

/** "checked 120 times, all quiet since 9:02 AM": the quiet summary a watch gives, from its counters alone. */
export const quietLine = (watch: WatchRow, moment: (instant: string) => string): string => {
  const { checks, wakes, quietRun, quietSince } = watch.stats;
  if (checks === 0) return 'Not checked yet.';
  const base = `Checked ${checks} ${checks === 1 ? 'time' : 'times'}, ${wakes} ${wakes === 1 ? 'wake' : 'wakes'}.`;
  if (quietRun === 0 || quietSince === undefined) return base;
  return `${base} ${quietRun} quiet in a row ${SINCE_LABEL} ${moment(quietSince)}.`;
};

/** One check of one watch, with the task it runs on. */
export interface TopicCheck {
  readonly task: TaskFace;
  readonly check: WatchCheckRow;
}

/** The most checks the Log lists: each watch keeps up to 20, so many watches would otherwise make a very long list. */
export const MAX_TOPIC_CHECKS = 50;

/** The recent checks of the topic's watches, newest first (a tie by task id), and whether more were left out. */
export const topicChecks = (
  watches: readonly TopicWatch[],
): { readonly checks: readonly TopicCheck[]; readonly more: boolean } => {
  const all = watches
    .flatMap(item => (item.kind === 'running' ? item.watch.recent.map(check => ({ task: item.task, check })) : []))
    .sort(
      (left, right) =>
        Date.parse(right.check.at) - Date.parse(left.check.at) ||
        left.task.id.localeCompare(right.task.id, 'en', { numeric: true }),
    );
  return { checks: all.slice(0, MAX_TOPIC_CHECKS), more: all.length > MAX_TOPIC_CHECKS };
};
