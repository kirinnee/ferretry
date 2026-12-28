/**
 * WHAT TOPICS PROVIDES TO A TEXT'S `#T12` (`conversation.reference-proof.topic`, docs/reference-standard.md §6). A topic is kept under an ask's
 * number (`#T12` is `A12`) and proves by ONE read of the topic itself: the number of an item is no topic, so its token stays text. It is this
 * plugin's own, so it stands on a machine without the Agenda.
 *
 * A press shows the topic beside the chat the words are in. Where there is no such chat (the Inbox, an item laid over the chat) it goes to
 * the chat of the topic's OWN ferret with that topic open beside it, and Back leads to where the reader was.
 */

import {
  type AppHookContext,
  type AppHookProviders,
  type AskedProofOptions,
  createAskedProof,
  type ReferenceProof,
  showTopicHere,
  topicAddress,
} from '@ferretry/app';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { readTopic } from '../contract/index.ts';
import type { TopicClient } from './lib/topic-runtime.ts';

type ProofClient = TopicClient & { readonly feed?: AskedProofOptions<unknown>['feed'] };

/** One daemon's proof of its topics. `show` is how one is shown beside the chat (the shell's; a test hands its own). */
export const topicProof = (
  client: ProofClient,
  daemon: string,
  show: typeof showTopicHere = showTopicHere,
): ReferenceProof => {
  const { found, ...asked } = createAskedProof({
    read: async id => {
      const { lead, state, topic } = await readTopic(client, id);
      return { lead, state, title: topic.title };
    },
    changes: onChange => client.subscribe?.(AsksChangedV2, change => onChange(change?.ask)) ?? (() => undefined),
    feed: client.feed,
  });
  return {
    scope: 'machine',
    ...asked,
    prove: key => {
      const topic = found(key);
      return topic === undefined ? undefined : { key, title: topic.title, state: topic.state };
    },
    here: (key, { ferret }, opener) =>
      ferret !== undefined &&
      found(key) !== undefined &&
      // Words in a page laid over the chat: the tab under it would open out of sight.
      !opener?.closest('[data-overlay-screen]') &&
      show({ daemon, ferret, topic: key }),
    href: key => {
      const topic = found(key);
      return topic === undefined ? undefined : topicAddress({ daemon, ferret: topic.lead, topic: key });
    },
  };
};

/** The half's `shell.hooks`, over this half's client on that daemon. */
export const referenceProofHooks: AppHookProviders = {
  'conversation.reference-proof.topic': ({ client, daemon }: AppHookContext) =>
    topicProof(client as unknown as ProofClient, daemon),
};
