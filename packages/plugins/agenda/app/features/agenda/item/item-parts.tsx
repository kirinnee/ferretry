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

import {
  groupMembers,
  groupOf,
  groupSpoken,
  groupTabLabel,
  groupTabs,
  pageToOpen,
} from '@ferretry/core-asks/contract/v2';
import { Fragment, type ReactNode, useEffect, useId, useState } from 'react';
import { AGENDA_ITEM_WORK_SLOT, type AgendaItemWorkSlotProps } from '../../../../contract/slots.ts';
import type { PlanOnPage } from '../../../hooks/use-plan-ask.ts';
import type { AgendaRound, AgendaRoundReply } from '../../../lib/agenda-round.ts';
import { isPlanCopy } from '../../../lib/plan-ask.ts';
import { currentRound, type ItemTab, itemPageOf, partShown, type Tick } from '../../../lib/item-page.ts';
import {
  GroupArrow,
  PageGroupList,
  PageTabs,
  PanelSlot,
  ShownWhole,
  pagePanelId,
  pageTabId,
  TopicMark,
  useSlotHasUsablePanels,
  WorkProse,
} from '../../../shell.ts';
import { AfterLine } from '../ask-need.tsx';
import { AskSection } from '../ask-section.tsx';
import { PlanFirst, PlanPages } from '../plan-pages.tsx';
import { ItemSections } from './item-sections.tsx';
import { ItemTodo } from './item-todo.tsx';
import { useItemTicks } from './use-item-ticks.ts';
import './item-parts.css';

export interface ItemAskProps {
  /**
   * Which part this draws: the NEED card with its "Then" line (stands with the top cards), the ANSWERS (a to-do's steps, a long form's sections: under the last top card, in the whole
   * width), or both in one place (the default).
   */
  readonly part?: 'need' | 'answers' | 'both';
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
  /** The cards of the item (context, where we are, links, tasks): they stand ABOVE the row of tabs, which holds only the item's own pages. */
  readonly children?: ReactNode;
  /** One page of the topic, drawn whole (`TopicTabBody`). */
  readonly renderTopicTab: (topicTab: string) => ReactNode;
  /** The title of a topic page, for the tab; absent: the page's id. */
  readonly topicTabTitle?: ((topicTab: string) => string | undefined) | undefined;
  /** Every page of the topic the item is on, by id: the ones the item names no tab for stand after its own tabs, by themselves. */
  readonly topicPages?: readonly string[] | undefined;
  /** The item is the yes to a plan: its first tab is that plan, drawn by the Board where it can show the very version asked about. */
  readonly plan?: PlanOnPage | undefined;
  /** The topic is being read for the first time: the row's height is kept free, so its tabs move no answer under a thumb. */
  readonly topicComing?: boolean | undefined;
  /**
   * The item's own tabs may DRAW a diagram, a chart or an inline picture. Only an item a ferret raised for itself says so: in an item of the
   * program ("Approve the plan") the tab's words are what the person says yes to, so a code block stands there as the code it is.
   */
  readonly illustrations?: boolean | undefined;
}

/** A topic's page the item itself does not name: a colon cannot be in a tab id, so it never takes one of the item's. */
const fromTopic = (page: string): ItemTab => ({ kind: 'topic', id: `topic:${page}`, topicTab: page });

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

/** The tab of a document whose item holds no copy of it. */
const DOCUMENT = {
  spec: { kind: 'own', id: 'plan', title: 'Plan', body: '' },
  design: { kind: 'own', id: 'design', title: 'Design', body: '' },
} satisfies Record<PlanOnPage['plan']['kind'], ItemTab>;

/** The document the yes is for, drawn by the Board. It draws no button and no word about the yes: the item's own buttons are the approval. */
function PlanTab({
  read,
  daemon,
  plan,
}: {
  readonly read: AgendaRound;
  readonly daemon: string;
  readonly plan: PlanOnPage;
}) {
  return (
    <PanelSlot
      daemon={daemon}
      key={`${read.id}:${plan.plan.task}:${plan.plan.kind}`}
      props={
        {
          item: read.id,
          task: plan.plan.task,
          kind: plan.plan.kind,
          stamp: read.etag,
          approve: 'host',
          onSpec: plan.onSeen,
        } satisfies AgendaItemWorkSlotProps
      }
      slot={AGENDA_ITEM_WORK_SLOT}
      subject={read.id}
    />
  );
}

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
  part = 'both',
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
      {part === 'answers' ? null : notice}
      {part === 'answers' || need === undefined || need === null ? null : (
        <AskSection
          docKey={`agenda:${read.id}:need`}
          label={open ? 'What I need from you' : 'What I needed from you'}
          ownName={!open}
          part="need"
          text={need}
        />
      )}
      {part !== 'need' && page.type === 'todo' ? (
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
      {part !== 'need' && page.type === 'long-form' ? (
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
      {part === 'answers' || after === undefined || (page.type !== 'todo' && page.type !== 'long-form') ? null : (
        <AfterLine words={after} />
      )}
    </div>
  );
}

/** The cards of the item, then its own tabs and the pages of its topic: the first tab stands open, no tab means no row (an old link to "Now" opens the item at its top). */
export function ItemParts({
  read,
  daemon,
  children,
  renderTopicTab,
  topicTabTitle,
  topicPages = [],
  topicComing = false,
  plan,
  illustrations = false,
}: ItemPartsProps) {
  const page = itemPageOf(read);
  const base = useId();
  const [shown, setShown] = useState('');
  /** The group whose small list of pages is open, and the page last read in each group. */
  const [listed, setListed] = useState<string | undefined>();
  const [lastRead, setLastRead] = useState<Record<string, string>>({});
  /** The pages of a plan's own copy that stood here whole, by item, tab and words: the next item's plan has pages of the same names. */
  const [readPages, setReadPages] = useState<ReadonlySet<string>>(new Set());
  const pageKey = (page: ItemTab): string => `${read.id}:${page.id}:${page.kind === 'own' ? page.body : ''}`;
  const written = page !== undefined && partShown(page, 'tabs') ? page.tabs : [];
  // The Board's view shows the whole document in one tab, so only the first page of the item's own copy keeps its place in the row.
  const copies = plan === undefined ? [] : written.filter(isPlanCopy);
  const unread = copies.filter(each => !readPages.has(pageKey(each)));
  // One yes to the whole text: it waits until EVERY page of the copy stood here.
  const allRead = copies.length > 0 && unread.length === 0;
  const onCopy = plan?.onCopy;
  useEffect(() => onCopy?.(allRead), [onCopy, allRead]);
  const byPanel = plan?.shown.by === 'panel' ? (copies[0] ?? DOCUMENT[plan.plan.kind]) : undefined;
  const own = byPanel === undefined ? written : [byPanel, ...written.filter(each => !copies.includes(each))];
  const named = new Set(own.flatMap(each => (each.kind === 'topic' ? [each.topicTab] : [])));
  const tabs = [...own, ...topicPages.filter(each => !named.has(each)).map(fromTopic)];
  const tab = tabs.find(each => each.id === shown) ?? tabs[0];
  const selected = tab === undefined ? '' : tab.id;
  // A topic page titled "Plan / Costs" lies under "Plan", as on the topic's own page: one tab for the group, its pages in a small list.
  const allTopicTabs = tabs.flatMap(each =>
    each.kind === 'topic' ? [{ id: each.id, title: titleOf(each, topicTabTitle) }] : [],
  );
  const entriesOf = (topicTabs: readonly { readonly id: string; readonly title: string }[]) => {
    const placed = new Set<string>();
    return tabs.flatMap(each => {
      const plain = {
        key: each.id,
        title: titleOf(each, topicTabTitle),
        members: [each.id],
        ...(each.kind === 'topic' ? { mark: <TopicMark size={14} /> } : {}),
      };
      if (each.kind !== 'topic') return [plain];
      const group = groupOf(topicTabs, each.id);
      if (group === undefined) return [plain];
      if (placed.has(group.name.toLowerCase())) return [];
      placed.add(group.name.toLowerCase());
      const inside = groupMembers(group).some(member => member.id === selected);
      const target = pageToOpen(group, inside ? selected : lastRead[group.name.toLowerCase()]);
      return [
        {
          key: target.id,
          title: groupTabLabel(group, inside ? selected : undefined),
          spoken: groupSpoken(group, inside ? selected : undefined),
          members: groupMembers(group).map(member => member.id),
          mark: <TopicMark size={14} />,
          badge: <GroupArrow />,
        },
      ];
    });
  };
  // Grouping must leave a row to press: when every page lies in ONE group there would be a single tab and no row at all, so the pages stand flat.
  const grouped = entriesOf(allTopicTabs);
  const flat = grouped.length < 2;
  const topicTabs = flat ? [] : allTopicTabs;
  const entries = flat ? entriesOf([]) : grouped;
  const current = entries.find(entry => entry.members.includes(selected))?.key ?? selected;
  const listedGroup =
    listed === undefined
      ? undefined
      : groupTabs(topicTabs).find(each => each.kind === 'group' && each.name.toLowerCase() === listed);
  const pick = (key: string, how: 'press' | 'key' = 'press'): void => {
    setShown(key);
    const group = groupOf(topicTabs, key);
    if (group !== undefined) {
      setLastRead(held => ({ ...held, [group.name.toLowerCase()]: key }));
      // The list opens on a PRESS only: an arrow key along the tabs opens the page and keeps the focus on the tab.
      setListed(how === 'press' ? group.name.toLowerCase() : undefined);
    } else setListed(undefined);
  };
  // The yes is held for a text on another tab than the one that is open.
  const planTab = byPanel ?? unread[0] ?? copies[0];
  const planFirst =
    plan !== undefined &&
    !plan.canApprove &&
    plan.newer === undefined &&
    read.state === 'open' &&
    planTab !== undefined &&
    tab !== undefined &&
    tab !== byPanel &&
    !copies.includes(tab);
  if (tabs.length === 0 && !topicComing) return <>{children}</>;
  return (
    <>
      {children}
      <div className="fy-item" data-item-looked-up="">
        {topicComing && tabs.length === 0 ? (
          <div aria-hidden="true" className="fy-item__tabsRoom" data-item-tabs-room="" />
        ) : null}
        <PageTabs
          base={base}
          current={current}
          label="Pages of this item"
          marker="data-item-tab"
          onPick={pick}
          sideways
          tabs={entries.map(({ members: _members, ...entry }) => entry)}
        />
        {listedGroup === undefined || listedGroup.kind !== 'group' ? null : (
          <PageGroupList
            anchorId={pageTabId(base, current)}
            group={listedGroup}
            onChoose={id => {
              const group = groupOf(topicTabs, id);
              if (group !== undefined) setLastRead(held => ({ ...held, [group.name.toLowerCase()]: id }));
              setListed(undefined);
              setShown(id);
            }}
            onClose={() => setListed(undefined)}
            openId={selected}
          />
        )}
        {/* One tab alone has no strip to be named by. */}
        {tab !== undefined && tabs.length === 1 ? (
          <h2 className="fy-ask-part__label">{titleOf(tab, topicTabTitle)}</h2>
        ) : null}
        <div
          className="fy-item__panel"
          id={pagePanelId(base)}
          {...(tabs.length < 2 ? {} : { 'aria-labelledby': pageTabId(base, selected), role: 'tabpanel' })}
        >
          {tab === undefined ? null : plan !== undefined && tab === byPanel ? (
            <PlanTab daemon={daemon} plan={plan} read={read} />
          ) : plan !== undefined && isPlanCopy(tab) && tab.kind === 'own' ? (
            // Written for the page by the machine: what is asked about stands there by its letters, and the yes waits until all of it does.
            <>
              <ShownWhole
                key={`${read.id}:${tab.id}`}
                onShown={whole =>
                  setReadPages(held => {
                    const key = pageKey(tab);
                    if (held.has(key) === whole) return held;
                    return new Set(whole ? [...held, key] : [...held].filter(each => each !== key));
                  })
                }
                written={tab.body}
              >
                <WorkProse docKey={`agenda:${read.id}:tab:${tab.id}`} text={tab.body} />
              </ShownWhole>
              <PlanPages
                onOpen={pick}
                pages={copies.map(each => each.id)}
                unread={unread.map(each => each.id)}
                waits={read.state === 'open' && plan.newer === undefined}
              />
            </>
          ) : tab.kind === 'own' ? (
            <WorkProse
              docKey={`agenda:${read.id}:tab:${tab.id}`}
              text={tab.body}
              {...(illustrations ? { illustrations } : {})}
            />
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
          {planFirst ? <PlanFirst onOpen={() => pick(planTab.id)} /> : null}
        </div>
      </div>
    </>
  );
}
