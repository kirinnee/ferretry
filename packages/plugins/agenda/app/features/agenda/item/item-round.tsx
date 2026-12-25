/**
 * THE ITEM'S PARTS ON THE ASK'S PAGE: mounts {@link ItemParts} for a round that carries an item page, wired to the machine. A tick goes to the
 * ticks route; the round is read again when Asks says this ask changed (a tick moves no version, so a second device only learns of his ticks
 * this way) and after any refused tick; a `from-topic` tab draws the topic's page whole (`TopicTabBody`), found in the topic the agenda is on.
 * The page draws this after the round's own words, so no part is drawn twice.
 */

import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { type ReactNode, useEffect, useRef } from 'react';
import { useTopic } from '../../../hooks/use-topic.ts';
import { TOPICS_OFF_PAGE_LINE, useTopicsOff } from '../../../hooks/use-topics-off.ts';
import type { AgendaRound, AgendaRoundReply } from '../../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../../lib/agenda-runtime.ts';
import { itemPageOf, tickItem, topicOf } from '../../../lib/item-page.ts';
import type { TopicReadView } from '../../../lib/topic-read.ts';
import { Button } from '../../../shell.ts';
import { TopicTabBody } from '../topic-tab-body.tsx';
import { ItemParts } from './item-parts.tsx';

/** How often the round is read again when the client has no event stream to say something moved. */
const REFRESH_MS = 20_000;

export interface ItemRoundProps {
  readonly runtime: AgendaRuntime;
  /** "You answered", or who else did (see `answeredLead`): said before the answer of a closed long form. */
  readonly answeredLead?: string | undefined;
  readonly read: AgendaRound;
  /** The ticks and the fields are off. */
  readonly disabled: boolean;
  /** The buttons that answer are off (also while a read is under way); default `disabled`. */
  readonly sendDisabled?: boolean | undefined;
  readonly pressed: string | null;
  readonly onAnswer: (round: AgendaRound, reply: AgendaRoundReply) => void;
  /** Reads the round again. */
  readonly onRefresh: () => void;
  /** "Mark all as done" is pressed (true: `false` back means nothing may start) or came to nothing (false). */
  readonly onWorking?: ((on: boolean) => boolean) | undefined;
  /** Words wait in the message box: they are not sent with a to-do or a long form. */
  readonly wordsStay: boolean;
  readonly onAsk?: ((label: string, text: string) => void) | undefined;
}

/** Reads the round again when Asks says an ask changed (this one, or any: the event names none), or on a timer where there is no stream. */
function useRoundRefresh(runtime: AgendaRuntime, onRefresh: () => void): void {
  const latest = useRef(onRefresh);
  latest.current = onRefresh;
  const { client } = runtime;
  useEffect(() => {
    const again = (): void => latest.current();
    const off = (
      client as { subscribe?: (event: typeof AsksChangedV2, listener: () => void) => () => void }
    ).subscribe?.(AsksChangedV2, again);
    if (off !== undefined) return off;
    const timer = setInterval(again, REFRESH_MS);
    globalThis.addEventListener?.('focus', again);
    return () => {
      clearInterval(timer);
      globalThis.removeEventListener?.('focus', again);
    };
  }, [client]);
}

/** The parts, with the topic's pages found in the topic the item is on. Read only when the item has a `from-topic` tab. */
function WithTopic({ topic, ...props }: ItemRoundProps & { readonly topic: string }) {
  const { state, reload } = useTopic(props.runtime, topic);
  // The page that was there stays while a read fails: one lost read must never replace a page he is reading with a false statement.
  const last = useRef<TopicReadView | undefined>(undefined);
  if (state.kind === 'ready') last.current = state.topic;
  const pages = (state.kind === 'ready' ? state.topic : last.current)?.topic.tabs ?? [];
  return (
    <Parts
      {...props}
      renderTopicTab={tabId => {
        const page = pages.find(each => each.id === tabId);
        if (page !== undefined)
          return <TopicTabBody docKey={`item:${props.read.id}:topic:${tabId}`} tab={page} tabs={pages} />;
        if (state.kind === 'reading') return <p role="status">Reading…</p>;
        if (state.kind === 'gone')
          return (
            <p className="fy-item__line" role="status">
              This topic can’t be shown here: it is gone, or topics are switched off on this machine.
            </p>
          );
        if (state.kind === 'failed')
          return (
            <p className="fy-item__line" data-item-topic-failed="" role="alert">
              Couldn’t read this page.{' '}
              <Button onClick={reload} size="sm" type="button" variant="quiet">
                Try again
              </Button>
            </p>
          );
        return (
          <p className="fy-item__line" role="status">
            This page is not in the topic any more.
          </p>
        );
      }}
      topicTabTitle={tabId => pages.find(each => each.id === tabId)?.title}
    />
  );
}

function Parts({
  runtime,
  answeredLead,
  read,
  disabled,
  sendDisabled,
  pressed,
  onAnswer,
  onRefresh,
  onWorking,
  wordsStay,
  onAsk,
  renderTopicTab,
  topicNotice,
  topicTabTitle,
}: ItemRoundProps & {
  readonly renderTopicTab: (tab: string) => ReactNode;
  readonly topicNotice?: ReactNode;
  readonly topicTabTitle?: ((tab: string) => string | undefined) | undefined;
}) {
  useRoundRefresh(runtime, onRefresh);
  return (
    <ItemParts
      answeredLead={answeredLead}
      daemon={runtime.connection.daemonId}
      disabled={disabled}
      sendDisabled={sendDisabled}
      onAnswer={onAnswer}
      onAsk={onAsk}
      onRefresh={onRefresh}
      onWorking={onWorking}
      onTick={tick => tickItem(runtime.client, read.id, tick)}
      owner={runtime.store}
      pressed={pressed}
      read={read}
      renderTopicTab={renderTopicTab}
      topicNotice={topicNotice}
      topicTabTitle={topicTabTitle}
      wordsStay={wordsStay}
    />
  );
}

/** On an item with a topic's page while topics are switched off: what he is asked about is missing here, so it says why. */
function TopicsOff() {
  return (
    <p className="fy-item__line" data-item-topics-off="" role="status">
      {TOPICS_OFF_PAGE_LINE}
    </p>
  );
}

export function ItemRound(props: ItemRoundProps) {
  const topicsOff = useTopicsOff(props.runtime.connection.daemonId);
  const page = itemPageOf(props.read);
  if (page === undefined) return null;
  // Off is said, not read: the machine would answer "no such topic", and that is not true.
  if (topicsOff) return <Parts {...props} renderTopicTab={() => null} topicNotice={<TopicsOff />} />;
  const topic = topicOf(props.read);
  if (topic !== undefined && page.tabs.some(tab => tab.kind === 'topic')) return <WithTopic {...props} topic={topic} />;
  return <Parts {...props} renderTopicTab={() => null} />;
}
