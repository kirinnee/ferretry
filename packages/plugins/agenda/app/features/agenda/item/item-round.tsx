/**
 * THE ITEM'S PARTS ON THE ASK'S PAGE: mounts {@link ItemParts} for a round that carries an item page, wired to the machine. A tick goes to the
 * ticks route; a stale one reads the round again; a `from-topic` tab draws the topic's page whole (`TopicTabBody`), found in the topic the
 * agenda is on. The page draws this after the round's own words, so no part is drawn twice.
 */

import type { ReactNode } from 'react';
import { useTopic } from '../../../hooks/use-topic.ts';
import type { AgendaRound, AgendaRoundReply } from '../../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../../lib/agenda-runtime.ts';
import { itemPageOf, tickItem, topicOf } from '../../../lib/item-page.ts';
import { TopicTabBody } from '../topic-tab-body.tsx';
import { ItemParts } from './item-parts.tsx';

export interface ItemRoundProps {
  readonly runtime: AgendaRuntime;
  readonly read: AgendaRound;
  readonly disabled: boolean;
  readonly pressed: string | null;
  readonly onAnswer: (round: AgendaRound, reply: AgendaRoundReply) => void;
  /** Reads the round again (a step's words changed under a tick). */
  readonly onStale: () => void;
  readonly onAsk?: ((label: string, text: string) => void) | undefined;
}

/** The parts, with the topic's pages found in the topic the item is on. Read only when the item has a `from-topic` tab. */
function WithTopic({ topic, ...props }: ItemRoundProps & { readonly topic: string }) {
  const { state } = useTopic(props.runtime, topic);
  const pages = state.kind === 'ready' ? state.topic.topic.tabs : [];
  return (
    <Parts
      {...props}
      renderTopicTab={tabId => {
        const page = pages.find(each => each.id === tabId);
        if (state.kind === 'reading') return <p role="status">Reading…</p>;
        if (page === undefined)
          return (
            <p className="fy-item__line" role="status">
              This page is not in the topic any more.
            </p>
          );
        return <TopicTabBody docKey={`item:${props.read.id}:topic:${tabId}`} tab={page} tabs={pages} />;
      }}
      topicTabTitle={tabId => pages.find(each => each.id === tabId)?.title}
    />
  );
}

function Parts({
  runtime,
  read,
  disabled,
  pressed,
  onAnswer,
  onStale,
  onAsk,
  renderTopicTab,
  topicTabTitle,
}: ItemRoundProps & {
  readonly renderTopicTab: (tab: string) => ReactNode;
  readonly topicTabTitle?: ((tab: string) => string | undefined) | undefined;
}) {
  return (
    <ItemParts
      daemon={runtime.connection.daemonId}
      disabled={disabled}
      onAnswer={onAnswer}
      onAsk={onAsk}
      onStale={onStale}
      onTick={tick => tickItem(runtime.client, read.id, tick)}
      owner={runtime.store}
      pressed={pressed}
      read={read}
      renderTopicTab={renderTopicTab}
      topicTabTitle={topicTabTitle}
    />
  );
}

export function ItemRound(props: ItemRoundProps) {
  const page = itemPageOf(props.read);
  if (page === undefined) return null;
  const topic = topicOf(props.read);
  if (topic !== undefined && page.tabs.some(tab => tab.kind === 'topic')) return <WithTopic {...props} topic={topic} />;
  return <Parts {...props} renderTopicTab={() => null} />;
}
