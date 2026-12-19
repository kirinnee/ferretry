/**
 * THE TOPIC'S TASKS, through the one generated client (Work E16): `GET /v1/board/topics/:ask`, its answer parsed with the board's own
 * schema. A failure throws: the panel says the read failed and keeps nothing.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { type TopicTasksResponse, TopicTasksResponseSchema } from '../../contract/index.ts';

export const TOPIC_TASKS = 'GET /v1/board/topics/:ask';

export const readTopicTasks = async (client: Pick<PluginClient, 'call'>, ask: string): Promise<TopicTasksResponse> =>
  TopicTasksResponseSchema.parse(await client.call(TOPIC_TASKS, { params: { ask } }));
