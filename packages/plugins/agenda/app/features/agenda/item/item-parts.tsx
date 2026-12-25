/**
 * THE PARTS OF THE NEW ITEM (plan 5). Given the read of an agenda that carries an item `page`, this draws what the page adds to the round:
 * "What I need from you", a to-do's steps, a long form's sections with their fields, and the item's tabs. It draws by `page.type`, never by the
 * round's action (a one-step to-do's action is got-it). A part named in `leftOut` draws nothing: no heading, no gap (`partShown` decides, here
 * and in every other place that draws an item).
 *
 * "What this is about", "Where we are" and the tasks are the round words' own (`AgendaRoundWords`); the answers of a choice, a got-it and a
 * form are the round view's own (`ask-need.tsx`, `ask-form.tsx`). A to-do ("Mark all as done") and a long form ("Send") are answered from
 * here, through `onAnswer`, and for those two types the round view draws no choices and no round form.
 *
 * Mounted only where {@link itemPageOf} found a page: an agenda without one never reaches this file.
 */

import { Fragment, type KeyboardEvent, type ReactNode, useId, useState } from 'react';
import { AGENDA_ITEM_WORK_SLOT, type AgendaItemWorkSlotProps } from '../../../../contract/slots.ts';
import type { AgendaRound, AgendaRoundReply } from '../../../lib/agenda-round.ts';
import { currentRound, type ItemTab, itemPageOf, partShown, type Tick } from '../../../lib/item-page.ts';
import { PanelSlot, useSlotHasUsablePanels, WorkProse } from '../../../shell.ts';
import { AskSection } from '../ask-section.tsx';
import { FieldsRead, ItemSectionsRead, ItemStepsRead } from './item-read-only.tsx';
import { ItemSections } from './item-sections.tsx';
import { ItemTodo } from './item-todo.tsx';
import { useItemTicks } from './use-item-ticks.ts';
import './item-parts.css';

export interface ItemPartsProps {
  readonly read: AgendaRound;
  /** "You answered", or who else did (see `answeredLead`): said before the answer of a closed long form. */
  readonly answeredLead?: string | undefined;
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
  /** Puts a quote of a part into the composer; absent: no Ask. */
  readonly onAsk?: ((label: string, text: string) => void) | undefined;
  /** A limited device (it reads and chats): the item is read whole (needs, tabs, steps with their ticks, the questions and texts of a form), and nothing in it can be pressed. */
  readonly limited?: boolean | undefined;
  /** One page of the topic, drawn whole (`TopicTabBody`). */
  readonly renderTopicTab: (topicTab: string) => ReactNode;
  /** The title of a topic page, for the tab; absent: the page's id. */
  readonly topicTabTitle?: ((topicTab: string) => string | undefined) | undefined;
}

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

export function ItemParts(props: ItemPartsProps) {
  const {
    read,
    answeredLead,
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
    onAsk,
    limited,
    renderTopicTab,
    topicTabTitle,
  } = props;
  const page = itemPageOf(read);
  const base = useId();
  const [shown, setShown] = useState(NOW);
  const open = read.state === 'open' && read.answering !== true;
  const canTick = open && !disabled && limited !== true;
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
  const tabs = partShown(page, 'tabs') ? page.tabs : [];
  const tab = tabs.find(each => each.id === shown);
  const keys = [NOW, ...tabs.map(each => each.id)];
  const selected = tab === undefined ? NOW : tab.id;
  // Arrow keys move along the tabs, as a tab strip does; Home and End go to the ends.
  const move = (key: string, event: KeyboardEvent<HTMLButtonElement>): void => {
    const at = keys.indexOf(key);
    const to =
      event.key === 'ArrowRight'
        ? at + 1
        : event.key === 'ArrowLeft'
          ? at - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? keys.length - 1
              : undefined;
    if (to === undefined) return;
    event.preventDefault();
    const next = keys[(to + keys.length) % keys.length] as string;
    setShown(next);
    document.getElementById(`${base}-tab-${next}`)?.focus();
  };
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
              aria-selected={each.key === selected}
              className="fy-item__tab"
              data-item-tab={each.key}
              id={`${base}-tab-${each.key}`}
              key={each.key}
              onClick={() => setShown(each.key)}
              onKeyDown={event => move(each.key, event)}
              role="tab"
              tabIndex={each.key === selected ? 0 : -1}
              type="button"
            >
              {each.title}
            </button>
          ))}
        </div>
      )}
      <div
        className="fy-item__panel"
        id={`${base}-panel`}
        {...(tabs.length === 0 ? {} : { 'aria-labelledby': `${base}-tab-${selected}`, role: 'tabpanel' })}
      >
        {tab === undefined ? (
          <>
            {partShown(page, 'need') && page.need !== undefined ? (
              <AskSection
                docKey={`agenda:${read.id}:need`}
                label={open ? 'What I need from you' : 'What I needed from you'}
                onAsk={onAsk}
                part="need"
                text={page.need}
              />
            ) : null}
            {limited === true && page.type === 'todo' ? (
              <ItemStepsRead isDone={ticks.isDone} page={page} read={read} />
            ) : limited === true && page.type === 'long-form' ? (
              <ItemSectionsRead
                fields={read.action.type === 'form' ? read.action.fields : []}
                page={page}
                read={read}
              />
            ) : limited === true ? (
              // Any other page of a form: its questions and what each offers, read whole.
              <FieldsRead fields={read.action.type === 'form' ? read.action.fields : []} />
            ) : page.type === 'todo' ? (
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
              />
            ) : null}
            {limited !== true && page.type === 'long-form' ? (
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
              />
            ) : null}
          </>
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
