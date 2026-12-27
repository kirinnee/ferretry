/**
 * THE PARTS OF THE NEW ITEM (plan 5). Given the read of an agenda that carries an item `page`, this draws what the page adds to the round, in two
 * places of the one column: {@link ItemAsk} is what he acts in ("What I need from you", a to-do's steps, a long form's sections with their fields), and
 * {@link ItemParts}, under the answers, is what he looks up (the tabs; the first, "Now", holds what the page hands it). It draws by `page.type`, never by the
 * round's action (a one-step to-do's action is got-it). A part named in `leftOut` draws nothing: no heading, no gap (`partShown` decides, here
 * and in every other place that draws an item).
 *
 * "What this is about", "Where we are" and the tasks are the round words' own (`AgendaRoundWords`); the answers of a choice, a got-it and a
 * form are the round view's own (`ask-need.tsx`, `ask-form.tsx`). A to-do ("Mark all as done") and a long form ("Send") are answered from
 * here, through `onAnswer`, and for those two types the round view draws no choices and no round form.
 *
 * An old agenda with no page of its own comes here only for the pages of its topic: they stand as tabs beside what the page hands in.
 */

import { Fragment, type ReactNode, useId, useState } from 'react';
import { AGENDA_ITEM_WORK_SLOT, type AgendaItemWorkSlotProps } from '../../../../contract/slots.ts';
import type { AgendaRound, AgendaRoundReply } from '../../../lib/agenda-round.ts';
import { currentRound, type ItemTab, itemPageOf, partShown, type Tick } from '../../../lib/item-page.ts';
import {
  PageTabs,
  PanelSlot,
  pagePanelId,
  pageTabId,
  TopicMark,
  useSlotHasUsablePanels,
  WorkProse,
} from '../../../shell.ts';
import { AfterLine } from '../ask-need.tsx';
import { AskSection } from '../ask-section.tsx';
import { ItemSections } from './item-sections.tsx';
import { ItemTodo } from './item-todo.tsx';
import { useItemTicks } from './use-item-ticks.ts';
import './item-parts.css';

export interface ItemAskProps {
  readonly read: AgendaRound;
  /** The ask in words, as far as it is not said already (`saidOnce`); absent: the page's own. `null`: said already. */
  readonly need?: string | null | undefined;
  /** Said over everything he acts in: what he is asked about that cannot be shown here. */
  readonly notice?: ReactNode;
  /** "You answered", or who else did (see `answeredLead`): said before the answer of a closed long form. */
  readonly answeredLead?: string | undefined;
  /** "Then: …", what the answer brings, over a to-do's or a long form's own buttons (`afterLine`); every other type has it over its answers. */
  readonly after?: string | undefined;
  /** "Mark all as done" is pressed (`true`; `false` back: do not start) or came to nothing (`false`). */
  readonly onWorking?: ((on: boolean) => boolean) | undefined;
  /** The machine the page is drawn for (the work slot is looked up on it, and a long form's picks are kept under it). */
  readonly daemon: string;
  /** Where this device keeps a long form's picks (the page's own owner object, as `AskForm`'s). */
  readonly owner: object;
  /** The round cannot be acted on now (read afresh, answered, or an answer is on its way). It also stops ticks. */
  /** The ticks and the fields are off (an answer is on its way, or the round is not open). */
  readonly disabled: boolean;
  /** The buttons that answer are off: also while the topic is read again, which must not close his keyboard by locking the fields. Default: `disabled`. */
  readonly sendDisabled?: boolean | undefined;
  /** The key whose answer is in flight (`form`, `got-it`), or null. */
  readonly pressed: string | null;
  readonly onAnswer: (round: AgendaRound, reply: AgendaRoundReply) => void;
  /** Sends one tick (`tickItem`); rejects with the machine's sentence when it is refused. */
  readonly onTick: (tick: Tick) => Promise<void>;
  /** The round is read again (after a refused tick, or when a step's words changed under one). */
  readonly onRefresh?: (() => void) | undefined;
  /** Words wait in the message box: they do not travel with a to-do or a long form, and the page says so. */
  readonly wordsStay?: boolean | undefined;
  /** The arrow of the message box sends the fields and the ticks (`typed`: with what stands in the box); absent: they need a button here. */
  readonly byArrow?: { readonly typed: boolean } | undefined;
  /** Told what stands in the fields or the ticks, at first and on every change. */
  readonly onReply?: ((reply: AgendaRoundReply | undefined) => void) | undefined;
}

export interface ItemPartsProps {
  readonly read: AgendaRound;
  readonly daemon: string;
  /** What stands under "Now": the parts to look up (where we are, the background, the links, the tasks). */
  readonly children?: ReactNode;
  /** There is nothing to look up but the tabs: no "Now", the first tab stands open. */
  readonly onlyTabs?: boolean | undefined;
  /** One page of the topic, drawn whole (`TopicTabBody`). */
  readonly renderTopicTab: (topicTab: string) => ReactNode;
  /** The title of a topic page, for the tab; absent: the page's id. */
  readonly topicTabTitle?: ((topicTab: string) => string | undefined) | undefined;
  /** Every page of the topic the item is on, by id: the ones the item names no tab for stand after its own tabs, by themselves. */
  readonly topicPages?: readonly string[] | undefined;
  /** The topic is being read for the first time: the row's height is kept free, so its tabs move no answer under a thumb. */
  readonly topicComing?: boolean | undefined;
}

/** A topic's page the item itself does not name: a colon cannot be in a tab id, so it never takes one of the item's. */
const fromTopic = (page: string): ItemTab => ({ kind: 'topic', id: `topic:${page}`, topicTab: page });

/** The key of the item's own page among its tabs: a colon cannot be in a tab id, so no tab can ever take it. */
const NOW = ':now';

const workTitle = (tab: Extract<ItemTab, { kind: 'work' }>): string =>
  `${tab.work === 'spec' ? 'Spec' : 'Cards'} of ${tab.task}`;

const titleOf = (tab: ItemTab, topicTabTitle: ItemPartsProps['topicTabTitle']): string =>
  tab.kind === 'own'
    ? tab.title
    : tab.kind === 'work'
      ? workTitle(tab)
      : tab.kind === 'unknown'
        ? (tab.title ?? 'More')
        : (topicTabTitle?.(tab.topicTab) ?? tab.topicTab);

function WorkTab({
  read,
  daemon,
  tab,
}: {
  readonly read: AgendaRound;
  readonly daemon: string;
  readonly tab: Extract<ItemTab, { kind: 'work' }>;
}) {
  const usable = useSlotHasUsablePanels(daemon, AGENDA_ITEM_WORK_SLOT);
  if (!usable)
    return (
      <WorkProse
        docKey={`agenda:${read.id}:work:${tab.id}`}
        text={`See the ${tab.work === 'spec' ? 'spec' : 'cards'} of &${tab.task}`}
      />
    );
  // The slot keeps a panel by its place, not by its props: a key of item, tab, task and kind makes the next tab a new panel.
  return (
    <Fragment key={`${read.id}:${tab.id}:${tab.task}:${tab.work}`}>
      <PanelSlot
        daemon={daemon}
        props={{ item: read.id, task: tab.task, kind: tab.work, stamp: read.etag } satisfies AgendaItemWorkSlotProps}
        slot={AGENDA_ITEM_WORK_SLOT}
        subject={read.id}
      />
    </Fragment>
  );
}

export function ItemAsk({
  read,
  need: said,
  notice,
  answeredLead,
  after,
  daemon,
  owner,
  disabled,
  sendDisabled,
  pressed,
  onAnswer,
  onTick,
  onRefresh,
  onWorking,
  wordsStay,
  byArrow,
  onReply,
}: ItemAskProps) {
  const page = itemPageOf(read);
  const open = read.state === 'open' && read.answering !== true;
  const canTick = open && !disabled;
  // Called whether or not there is a page (a hook is never skipped); a page-less read has no steps to tick.
  const ticks = useItemTicks({
    page: page ?? {
      type: 'got-it',
      leftOut: new Set(),
      tabs: [],
      steps: [],
      sections: [],
      ticksRound: undefined,
      done: new Set(),
    },
    round: page?.ticksRound ?? currentRound(read),
    canTick,
    onTick,
    stamp: read,
    onRefresh,
  });
  if (page === undefined) return null;
  const need = said === undefined && partShown(page, 'need') ? page.need : said;
  return (
    <div className="fy-item" data-item-type={page.type}>
      {notice}
      {need === undefined || need === null ? null : (
        <AskSection
          docKey={`agenda:${read.id}:need`}
          label={open ? 'What I need from you' : 'What I needed from you'}
          ownName={!open}
          part="need"
          text={need}
        />
      )}
      {page.type === 'todo' ? (
        <ItemTodo
          canTick={canTick}
          disabled={sendDisabled ?? disabled}
          onWorking={onWorking}
          open={open}
          onAnswer={onAnswer}
          page={page}
          pressed={pressed}
          read={read}
          ticks={ticks}
          wordsStay={wordsStay === true}
          byArrow={byArrow}
          onReply={onReply}
        />
      ) : null}
      {page.type === 'long-form' ? (
        <ItemSections
          answeredLead={answeredLead}
          daemon={daemon}
          disabled={disabled}
          sendDisabled={sendDisabled}
          onAnswer={onAnswer}
          owner={owner}
          page={page}
          pressed={pressed}
          read={read}
          wordsStay={wordsStay === true}
          byArrow={byArrow !== undefined}
          onReply={onReply}
        />
      ) : null}
      {after === undefined || (page.type !== 'todo' && page.type !== 'long-form') ? null : <AfterLine words={after} />}
    </div>
  );
}

/** What is looked up: the item's own tabs and the pages of its topic, beside "Now". With no tab there is no strip, only what the page hands in. */
export function ItemParts({
  read,
  daemon,
  children,
  onlyTabs = false,
  renderTopicTab,
  topicTabTitle,
  topicPages = [],
  topicComing = false,
}: ItemPartsProps) {
  const page = itemPageOf(read);
  const base = useId();
  const [shown, setShown] = useState(NOW);
  const own = page !== undefined && partShown(page, 'tabs') ? page.tabs : [];
  const named = new Set(own.flatMap(each => (each.kind === 'topic' ? [each.topicTab] : [])));
  const tabs = [...own, ...topicPages.filter(each => !named.has(each)).map(fromTopic)];
  const tab = tabs.find(each => each.id === shown) ?? (onlyTabs ? tabs[0] : undefined);
  const selected = tab === undefined ? NOW : tab.id;
  if (onlyTabs && tabs.length === 0 && !topicComing) return null;
  return (
    <div className="fy-item" data-item-looked-up="">
      {topicComing && tabs.length === 0 ? (
        <div aria-hidden="true" className="fy-item__tabsRoom" data-item-tabs-room="" />
      ) : null}
      <PageTabs
        base={base}
        current={selected}
        label="Pages of this item"
        marker="data-item-tab"
        onPick={setShown}
        tabs={[
          ...(onlyTabs ? [] : [{ key: NOW, title: 'Now' }]),
          ...tabs.map(each => ({
            key: each.id,
            title: titleOf(each, topicTabTitle),
            ...(each.kind === 'topic' ? { mark: <TopicMark size={14} /> } : {}),
          })),
        ]}
      />
      {/* One tab alone has no strip to be named by. */}
      {onlyTabs && tab !== undefined && tabs.length === 1 ? (
        <h2 className="fy-ask-part__label">{titleOf(tab, topicTabTitle)}</h2>
      ) : null}
      <div
        className="fy-item__panel"
        id={pagePanelId(base)}
        {...(tabs.length + (onlyTabs ? 0 : 1) < 2
          ? {}
          : { 'aria-labelledby': pageTabId(base, selected), role: 'tabpanel' })}
      >
        {tab === undefined ? (
          children
        ) : tab.kind === 'own' ? (
          <WorkProse docKey={`agenda:${read.id}:tab:${tab.id}`} text={tab.body} />
        ) : tab.kind === 'unknown' ? (
          <p className="fy-item__line" data-item-unknown="" role="status">
            Update the app to see this page.
          </p>
        ) : tab.kind === 'topic' ? (
          // One key per item and tab: a choice made inside one topic page (a view's Table, say) is never carried to the next.
          <Fragment key={`${read.id}:${tab.id}`}>{renderTopicTab(tab.topicTab)}</Fragment>
        ) : (
          <WorkTab daemon={daemon} read={read} tab={tab} />
        )}
      </div>
    </div>
  );
}
