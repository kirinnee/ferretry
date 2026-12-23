/**
 * THE PARTS OF THE NEW ITEM (plan 5). Given the read of an agenda that carries an item `page`, this draws what the page adds to the round:
 * "What I need from you", a to-do's steps, a long form's sections with their fields, and the item's tabs. It draws by `page.type`, never by the
 * round's action (a one-step to-do's action is got-it). A part named in `leftOut` draws nothing: no heading, no gap (`partShown` decides, here
 * and in every other place that draws an item).
 *
 * "What this is about", "Where we are" and the tasks are the round words' own (`AgendaRoundWords`); the answers of a choice, a got-it and a
 * form are the round view's own (`ask-need.tsx`, `ask-form.tsx`). A to-do ("Mark all as done") and a long form ("Send") are answered from
 * here, through `onAnswer`.
 *
 * Mounted only where {@link itemPageOf} found a page: an agenda without one never reaches this file.
 */

import { Fragment, type ReactNode, useId, useState } from 'react';
import { AGENDA_ITEM_WORK_SLOT, type AgendaItemWorkSlotProps } from '../../../../contract/slots.ts';
import type { AgendaRound, AgendaRoundReply } from '../../../lib/agenda-round.ts';
import { currentRound, type ItemTab, itemPageOf, partShown, type Tick } from '../../../lib/item-page.ts';
import { PanelSlot, useSlotHasUsablePanels, WorkProse } from '../../../shell.ts';
import { AskSection } from '../ask-section.tsx';
import { ItemSections } from './item-sections.tsx';
import { ItemTodo } from './item-todo.tsx';
import { useItemTicks } from './use-item-ticks.ts';
import './item-parts.css';

export interface ItemPartsProps {
  readonly read: AgendaRound;
  /** The machine the page is drawn for (the work slot is looked up on it). */
  readonly daemon: string;
  /** Where this device keeps a long form's picks (the page's own owner object, as `AskForm`'s). */
  readonly owner: object;
  /** The round cannot be acted on now (read afresh, answered, or an answer is on its way). It also stops ticks. */
  readonly disabled: boolean;
  /** The key whose answer is in flight (`form`, `got-it`), or null. */
  readonly pressed: string | null;
  readonly onAnswer: (round: AgendaRound, reply: AgendaRoundReply) => void;
  /** Sends one tick (`tickItem`); rejects with the machine's sentence when it is refused. */
  readonly onTick: (tick: Tick) => Promise<void>;
  /** The machine says a step's words changed since they were drawn: the round is read again. */
  readonly onStale?: (() => void) | undefined;
  /** Puts a quote of a part into the composer; absent: no Ask. */
  readonly onAsk?: ((label: string, text: string) => void) | undefined;
  /** One page of the topic, drawn whole (`TopicTabBody`). */
  readonly renderTopicTab: (topicTab: string) => ReactNode;
  /** The title of a topic page, for the tab; absent: the page's id. */
  readonly topicTabTitle?: ((topicTab: string) => string | undefined) | undefined;
}

const NOW = 'now';

const workTitle = (tab: Extract<ItemTab, { kind: 'work' }>): string =>
  `${tab.work === 'spec' ? 'Spec' : 'Cards'} of ${tab.task}`;

const titleOf = (tab: ItemTab, topicTabTitle: ItemPartsProps['topicTabTitle']): string =>
  tab.kind === 'own'
    ? tab.title
    : tab.kind === 'work'
      ? workTitle(tab)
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

export function ItemParts(props: ItemPartsProps) {
  const { read, daemon, owner, disabled, pressed, onAnswer, onTick, onStale, onAsk, renderTopicTab, topicTabTitle } =
    props;
  const page = itemPageOf(read);
  const base = useId();
  const [shown, setShown] = useState(NOW);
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
    round: currentRound(read),
    canTick,
    onTick,
    onStale,
  });
  if (page === undefined) return null;
  const tabs = partShown(page, 'tabs') ? page.tabs : [];
  const tab = tabs.find(each => each.id === shown);
  return (
    <div className="fy-item" data-item-type={page.type}>
      {tabs.length === 0 ? null : (
        <div aria-label="Pages of this item" className="fy-item__tabs" role="tablist">
          {[
            { key: NOW, title: 'Now' },
            ...tabs.map(each => ({ key: each.id, title: titleOf(each, topicTabTitle) })),
          ].map(each => (
            <button
              aria-controls={`${base}-panel`}
              aria-selected={tab === undefined ? each.key === NOW : each.key === shown}
              className="fy-item__tab"
              data-item-tab={each.key}
              key={each.key}
              onClick={() => setShown(each.key)}
              role="tab"
              type="button"
            >
              {each.title}
            </button>
          ))}
        </div>
      )}
      <div className="fy-item__panel" id={`${base}-panel`} role={tabs.length === 0 ? undefined : 'tabpanel'}>
        {tab === undefined ? (
          <>
            {partShown(page, 'need') && page.need !== undefined ? (
              <AskSection
                docKey={`agenda:${read.id}:need`}
                label="What I need from you"
                onAsk={onAsk}
                part="need"
                text={page.need}
              />
            ) : null}
            {page.type === 'todo' ? (
              <ItemTodo
                canTick={canTick}
                disabled={disabled}
                onAnswer={onAnswer}
                page={page}
                pressed={pressed}
                read={read}
                ticks={ticks}
              />
            ) : null}
            {page.type === 'long-form' ? (
              <ItemSections
                disabled={disabled || !open}
                onAnswer={onAnswer}
                owner={owner}
                page={page}
                pressed={pressed}
                read={read}
              />
            ) : null}
          </>
        ) : tab.kind === 'own' ? (
          <WorkProse docKey={`agenda:${read.id}:tab:${tab.id}`} text={tab.body} />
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
