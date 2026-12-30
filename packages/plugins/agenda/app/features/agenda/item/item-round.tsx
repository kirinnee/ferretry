/**
 * THE ITEM'S PARTS ON THE ASK'S PAGE: mounts {@link ItemParts} for a round that carries an item page, wired to the machine. A tick goes to the
 * ticks route; the round is read again when Asks says this ask changed (a tick moves no version, so a second device only learns of his ticks
 * this way) and after any refused tick; the pages of the topic the agenda is on
 * stand as tabs by themselves, each shown whole and drawn by Topics (its panel in this page's slot).
 * What he acts in ({@link ItemRoundAsk}) stands over the answers, the rest ({@link ItemRound}) under them.
 */

import { AsksChangedV2, type TopicReadView } from '@ferretry/core-asks/contract/v2';
import { type AskRow, ITEM_TOPIC_PAGE_SLOT, type ItemTopicPageSlotProps } from '../../../../contract/index.ts';
import { type ReactNode, useEffect, useRef } from 'react';
import { TOPICS_OFF_PAGE_LINE, useTopicsOff } from '../../../hooks/use-topics-off.ts';
import type { PlanOnPage } from '../../../hooks/use-plan-ask.ts';
import type { AgendaRound } from '../../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../../lib/agenda-runtime.ts';
import { itemPageOf, partShown, taskOfItem, tickItem, topicOf } from '../../../lib/item-page.ts';
import { readTopic } from '../../../lib/topic-read.ts';
import { Button, PanelSlot, useLiveRead } from '../../../shell.ts';
import type { ActsOnPage } from '../../../hooks/use-item-acts.ts';
import { actName, actTabName, itemActTab, type ItemAct, tabName } from '../../../lib/item-acts.ts';
import { AskedElsewhere } from './asked-elsewhere.tsx';
import { ItemTopicLine } from './item-topic-line.tsx';
import { type ItemRequests, requestTabName } from '../../../lib/item-requests.ts';
import { RequestOnItem, RequestsTodo, useRequestNames } from './item-requests.tsx';
import { ActFoot, ActNote, ActSeen, ActTextEnd, ActsTodo, actsLeft } from './item-acts.tsx';
import { ItemAsk, type ItemAskProps, ItemParts, type ItemPartsProps, TODO_TAB } from './item-parts.tsx';

/** How often the round is read again when the client has no event stream to say something moved. */
const REFRESH_MS = 20_000;

export interface ItemRoundProps {
  readonly runtime: AgendaRuntime;
  readonly read: AgendaRound;
  /** Reads the round again. */
  readonly onRefresh: () => void;
  /** The first tab, "Now"; `todo`, `ferret`, `overPlan`, `go` and `onOpen` as `ItemPartsProps` says. */
  readonly children?: ReactNode;
  readonly todo?: ItemPartsProps['todo'];
  readonly ferret?: ItemPartsProps['ferret'];
  readonly overPlan?: ItemPartsProps['overPlan'];
  readonly go?: ItemPartsProps['go'];
  readonly onOpen?: ItemPartsProps['onOpen'];
  /** What is approved on this item (`use-item-acts.ts`), and the way to one of its tabs. */
  readonly acts?: ActsOnPage | undefined;
  readonly onGo?: ((tab: string) => void) | undefined;
  /** The Requests it shows (`lib/item-requests.ts`). */
  readonly requests?: ItemRequests | undefined;
  readonly onRequestPressed?: ((request: string) => void) | undefined;
  readonly onRequestAnswered?: ((request: string, only?: 'yes') => void) | undefined;
  /** The item is the yes to a plan (`use-plan-ask.ts`). */
  readonly plan?: PlanOnPage | undefined;
  /** Told where the document a yes is for stands (`ItemPartsProps.onPlanTab`). */
  readonly onPlanTab?: ItemPartsProps['onPlanTab'];
  /** Goes to another item; absent where the page belongs to a frame that goes on by itself. */
  readonly onItem?: ((row: AskRow) => void) | undefined;
  /** The item is a ferret's own (no Request, not a right the program asks): its own tabs may draw illustrations (`ItemPartsProps.illustrations`). */
  readonly illustrations?: boolean | undefined;
}

/** What he acts in, wired to the machine: his ticks go to the ticks route. */
export function ItemRoundAsk({
  runtime,
  ...props
}: Omit<ItemAskProps, 'daemon' | 'owner' | 'onTick' | 'notice'> & { readonly runtime: AgendaRuntime }) {
  const topicsOff = useTopicsOff(runtime.connection.daemonId);
  const page = itemPageOf(props.read);
  // He is asked about a page he cannot see: said over the answers, whichever tab is open.
  const unseen = topicsOff && partShown(page, 'tabs') && page?.tabs.some(each => each.kind === 'topic') === true;
  return (
    <ItemAsk
      {...props}
      daemon={runtime.connection.daemonId}
      notice={unseen ? <TopicsOff /> : undefined}
      onTick={tick => tickItem(runtime.client, props.read.id, tick)}
      owner={runtime.store}
    />
  );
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
  const shown = state.kind === 'ready' ? state.value : last.current;
  const pages = shown?.topic.tabs ?? [];
  return (
    <>
      <ItemTopicLine id={topic} runtime={props.runtime} view={shown} />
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
                    lead: (state.kind === 'ready' ? state.value : last.current)?.lead,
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
    </>
  );
}

function Parts({
  runtime,
  read,
  onRefresh,
  children,
  todo,
  ferret,
  overPlan,
  go,
  onOpen,
  plan,
  onPlanTab,
  onItem,
  acts,
  requests,
  onRequestPressed,
  onRequestAnswered,
  onGo,
  renderTopicTab,
  topicPages,
  topicComing,
  topicTabTitle,
  illustrations,
}: ItemRoundProps & {
  readonly renderTopicTab: (tab: string) => ReactNode;
  readonly topicTabTitle?: ((tab: string) => string | undefined) | undefined;
  readonly topicPages?: readonly string[] | undefined;
  readonly topicComing?: boolean | undefined;
}) {
  useRoundRefresh(runtime, onRefresh);
  const several = acts?.several === true ? acts : undefined;
  // One Request alone stands under "Now" (the page draws it there); every other stands in its own tab and in the list.
  const inTabs = requests === undefined || requests.bottom !== undefined ? [] : requests.each;
  const daemon = runtime.connection.daemonId;
  const nameOf = useRequestNames(daemon);
  const left = (several === undefined ? 0 : actsLeft(several)) + inTabs.filter(each => each.state === 'open').length;
  // Beside a question of the item's own, one yes that waits is said by its name and opened at once.
  const [only] = several?.each.filter(each => each.state !== 'ended') ?? [];
  const lone = left === 1 && read.action.type !== 'got-it' && only?.state !== 'resting' ? only : undefined;
  const openRequestTab = (request: string): void => {
    const tab = itemPageOf(read)?.tabs.find(each => each.kind === 'request' && each.request === request);
    if (tab !== undefined) onGo?.(tab.id);
  };
  const openAct = (act: ItemAct): void => {
    const tab = itemActTab(read, act);
    if (tab !== undefined) onGo?.(tab);
  };
  return (
    <ItemParts
      daemon={runtime.connection.daemonId}
      go={go}
      ferret={ferret}
      onPlanTab={onPlanTab}
      onOpen={onOpen}
      overPlan={overPlan}
      plan={plan}
      renderRequest={
        inTabs.length === 0
          ? undefined
          : request => {
              const one = inTabs.find(each => each.id === request);
              return one === undefined ? null : (
                <RequestOnItem
                  daemon={daemon}
                  onAnswered={onRequestAnswered}
                  onPressed={onRequestPressed}
                  onOpen={onItem === undefined ? undefined : id => onItem({ id } as AskRow)}
                  request={one}
                />
              );
            }
      }
      requestName={request =>
        tabName(requestTabName(nameOf(request, inTabs.findIndex(each => each.id === request) + 1)))
      }
      renderAct={(tab, seen) => {
        const act = acts?.each.find(each => each.kind === tab.work && each.thing === tab.task);
        if (act === undefined || acts === undefined) return null;
        return (
          <>
            <ActSeen act={act} acts={acts} seen={seen} />
            <ActTextEnd act={act} acts={acts} />
            {acts.several ? <ActFoot act={act} acts={acts} /> : null}
          </>
        );
      }}
      workName={tab => {
        const act = acts?.each.find(each => each.kind === tab.work && each.thing === tab.task);
        return act === undefined ? undefined : actTabName(act);
      }}
      renderAsked={(asked, asks) => {
        // By the thing and the version on the screen: the Board may hear a moment later which question asks for it (`asks`).
        const act = acts?.each.find(
          each => each.kind === asked.kind && each.thing === asked.task && each.version === asked.version,
        );
        // The yes is pressed on this very item: nothing leads elsewhere, and what to look at before it stands here.
        if (act !== undefined && acts !== undefined) return <ActNote act={act} acts={acts} runtime={runtime} />;
        return <AskedElsewhere asks={asks} onOpen={onItem} plan={asked} runtime={runtime} />;
      }}
      task={taskOfItem(read, plan?.plan.task)}
      todo={
        several === undefined && inTabs.length === 0 ? (
          todo
        ) : (
          <>
            {several === undefined ? null : <ActsTodo acts={several} onOpen={openAct} />}
            {inTabs.length === 0 ? null : <RequestsTodo daemon={daemon} onOpen={openRequestTab} requests={inTabs} />}
            {todo}
          </>
        )
      }
      todoLeft={left}
      // The first line of "Now": an answer to the item's own question is no yes to these, so he hears of them before he gives it.
      overNow={
        left === 0 ? null : (
          <button
            className="fy-ask-need__below"
            data-acts-to-list=""
            onClick={() => (lone === undefined ? onGo?.(TODO_TAB) : openAct(lone))}
            type="button"
          >
            {lone === undefined
              ? `To do: ${left} to read and ${inTabs.length === 0 ? 'approve' : 'answer'}`
              : `Also waiting for your yes: ${actName(lone)}`}{' '}
            →
          </button>
        )
      }
      illustrations={illustrations}
      read={read}
      renderTopicTab={renderTopicTab}
      topicComing={topicComing}
      topicPages={topicPages}
      topicTabTitle={topicTabTitle}
    >
      {children}
    </ItemParts>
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
  // An old item with no page of its own has only the pages of its topic and the documents of its task to show here.
  if (page === undefined && (topicsOff || topic === undefined) && taskOfItem(props.read, undefined) === undefined)
    return <Parts {...props} renderTopicTab={() => null} />;
  // Off is said, not read: the machine would answer "no such topic", and that is not true.
  if (topicsOff) return <Parts {...props} renderTopicTab={() => <p className="fy-item__line">Topics are off.</p>} />;
  if (topic !== undefined && topic !== props.read.id) return <WithTopic {...props} topic={topic} />;
  return <Parts {...props} renderTopicTab={() => null} />;
}
