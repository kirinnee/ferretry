/** What the topic page reads a machine through: the client the shell built this half with, and which machine that is. */
import { daemonOfClient } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { TopicCall } from '../../contract/index.ts';

/** The machine's client, with its events, and whether they come at all, where the shell hands them. */
export type TopicClient = TopicCall & Partial<Pick<PluginClient, 'subscribe' | 'feed'>>;

export interface TopicRuntime {
  readonly client: TopicClient;
  readonly daemon: string;
}

/** The runtime over the client one half was built with (a client the shell did not make is this machine's). */
export const topicRuntime = (client: PluginClient): TopicRuntime => ({
  client: client as unknown as TopicClient,
  daemon: daemonOfClient(client) ?? 'this',
});
