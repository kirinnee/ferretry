/**
 * THE TOPIC'S TREE, through the one generated client (Work E16): `GET /v1/board/topics/:ask`, the route the board owns for a topic
 * (E7b), its answer parsed with the board's own schema. A failure throws: a panel says the read failed and keeps nothing.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { type TopicTreeResponse, TopicTreeResponseSchema } from '../../contract/index.ts';

export const TOPIC_TREE = 'GET /v1/board/topics/:ask';

export const fetchTopicTree = async (client: Pick<PluginClient, 'call'>, ask: string): Promise<TopicTreeResponse> =>
  TopicTreeResponseSchema.parse(await client.call(TOPIC_TREE, { params: { ask } }));
