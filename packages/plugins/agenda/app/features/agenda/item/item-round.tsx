/**
 * THE ITEM'S PARTS ON THE ASK'S PAGE: mounts {@link ItemParts} for a round that carries an item page, wired to the machine. A tick goes to the
 * ticks route; the round is read again when Asks says this ask changed (a tick moves no version, so a second device only learns of his ticks
 * this way) and after any refused tick; the pages of the topic the agenda is on
 * stand as tabs by themselves, each shown whole and drawn by Topics (its panel in this page's slot).
 * The page draws this after the round's own words, so no part is drawn twice.
 */

import { AsksChangedV2, type TopicReadView } from '@ferretry/core-asks/contract/v2';
import { ITEM_TOPIC_PAGE_SLOT, type ItemTopicPageSlotProps } from '../../../../contract/index.ts';
import { type ReactNode, useEffect, useRef } from 'react';
import { TOPICS_OFF_PAGE_LINE, useTopicsOff } from '../../../hooks/use-topics-off.ts';
import type { AgendaRound, AgendaRoundReply } from '../../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../../lib/agenda-runtime.ts';
import { itemPageOf, tickItem, topicOf } from '../../../lib/item-page.ts';
import { readTopic } from '../../../lib/topic-read.ts';
import { Button, PanelSlot, useLiveRead } from '../../../shell.ts';
import { ItemParts } from './item-parts.tsx';

/** How often the round is read again when the client has no event stream to say something moved. */
const REFRESH_MS = 20_000;

export interface ItemRoundProps {
  readonly runtime: AgendaRuntime;
  /** "Then: …", over the buttons of a to-do or a long form. */
  readonly after?: string | undefined;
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

/**
 * The parts, with the topic's pages found in the topic the item is on: the owner reads what an item is about beside it, whether or not the ferret
 * named a page. A topic with no page, or one that cannot be read, adds nothing.
 */
function WithTopic({ topic, ...props }: ItemRoundProps & { readonly topic: string }) {
  const daemon = props.runtime.connection.daemonId;
  const { state, reload } = useLiveRead(props.runtime.client, topic, readTopic, AsksChangedV2);
  // The page that was there stays while a read fails: one lost read must never replace a page he is reading with a false statement.
  const last = useRef<TopicReadView | undefined>(undefined);
  if (state.kind === 'ready') last.current = state.value;
  const pages = (state.kind === 'ready' ? state.value : last.current)?.topic.tabs ?? [];
  return (
    <Parts
      {...props}
      renderTopicTab={tabId => {
        const page = pages.find(each => each.id === tabId);
        // Always the slot: while the machine's plugins are read again it keeps what it drew, and it says its own reason when it cannot draw.
        if (page !== undefined)
          return (
            <PanelSlot
              daemon={daemon}
              key={tabId}
              props={{
                ...({
                  tab: page,
                  tabs: pages,
                  docKey: `item:${props.read.id}:topic:${tabId}`,
                } satisfies ItemTopicPageSlotProps),
              }}
              slot={ITEM_TOPIC_PAGE_SLOT}
              subject={topic}
            />
          );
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
      topicComing={state.kind === 'reading' && last.current === undefined}
      topicPages={pages.map(each => each.id)}
      topicTabTitle={tabId => pages.find(each => each.id === tabId)?.title}
    />
  );
}

function Parts({
  runtime,
  answeredLead,
  after,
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
  topicPages,
  topicComing,
  topicTabTitle,
}: ItemRoundProps & {
  readonly renderTopicTab: (tab: string) => ReactNode;
  readonly topicNotice?: ReactNode;
  readonly topicTabTitle?: ((tab: string) => string | undefined) | undefined;
  readonly topicPages?: readonly string[] | undefined;
  readonly topicComing?: boolean | undefined;
}) {
  useRoundRefresh(runtime, onRefresh);
  return (
    <ItemParts
      after={after}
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
      topicComing={topicComing}
      topicPages={topicPages}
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
  const topic = topicOf(props.read);
  // An old item with no page of its own has only its topic's pages to show here.
  if (page === undefined && (topicsOff || topic === undefined)) return null;
  // Off is said, not read: the machine would answer "no such topic", and that is not true.
  if (topicsOff) return <Parts {...props} renderTopicTab={() => null} topicNotice={<TopicsOff />} />;
  if (topic !== undefined && topic !== props.read.id) return <WithTopic {...props} topic={topic} />;
  return <Parts {...props} renderTopicTab={() => null} />;
}
