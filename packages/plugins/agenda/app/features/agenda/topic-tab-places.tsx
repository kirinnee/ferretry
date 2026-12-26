/**
 * THE TABS OF A TOPIC PAGE, EACH A PLACE OF ITS OWN (topics-plugin/PLAN.md step 5, first half). The page draws its tab list and its panel
 * FROM this table and knows nothing of what a tab holds: a tab is a label, an optional badge and a body, all given the same small props.
 * The screen, the ids and the `?tab=` address are exactly what they were. Later the table is what moves into the Topics plugin, and
 * Agenda, Board and Loops each register their own entry; until then every entry is filled from this folder.
 */

import type { ReactNode } from 'react';
import {
  AGENDA_TOPIC_CHECKS_SLOT,
  AGENDA_TOPIC_TASKS_SLOT,
  AGENDA_TOPIC_WATCHES_SLOT,
} from '../../../contract/slots.ts';
import type { MoreOpen } from '../../hooks/use-open-agendas.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { TOPIC_TAB_LABEL, type TopicTabId, waitingAgendas } from '../../lib/topic-model.ts';
import type { AgendaSummaryRead, TopicReadView } from '../../lib/topic-read.ts';
import { PanelSlot, useSlotHasUsablePanels, WorkProse } from '../../shell.ts';
import { TopicDecisions } from './topic-decisions.tsx';
import { TopicLog } from './topic-log.tsx';

/** What a tab of a topic is given: the topic as it was read, the agendas open on it, and the one thing a body may ask the page to do. */
export interface TopicTabPlaceProps {
  readonly runtime: AgendaRuntime;
  readonly daemon: string;
  /** The topic's ask id. */
  readonly id: string;
  readonly read: TopicReadView;
  readonly open: { readonly agendas: readonly AgendaSummaryRead[]; readonly more: MoreOpen };
  /** Changes whenever the topic read moved: what each decision draws is read again on it. */
  readonly stamp: string;
  /** Reads the topic again (after an answer). */
  readonly reload: () => void;
}

/** One tab: its words, the badge beside them (nothing when there is none) and what its panel draws. */
export interface TopicTabPlace {
  readonly label: string;
  /** The plugin the tab belongs to: where the machine says it is switched off there is no such tab. */
  readonly plugin?: 'board' | 'loops';
  readonly badge?: (props: TopicTabPlaceProps) => ReactNode;
  readonly Body: (props: TopicTabPlaceProps) => ReactNode;
}

/** A tab whose panel another plugin contributes: the slot, or a plain line when nothing is installed. */
function SlotTab({
  daemon,
  slot,
  topic,
  empty,
}: {
  readonly daemon: string;
  readonly slot: string;
  readonly topic: string;
  readonly empty: string;
}) {
  const usable = useSlotHasUsablePanels(daemon, slot);
  return usable ? (
    <PanelSlot daemon={daemon} props={{ topic }} slot={slot} subject={topic} />
  ) : (
    <p className="fy-topic__muted" data-empty={slot} role="status">
      {empty}
    </p>
  );
}

/** A line another plugin may add to a tab: its slot when a panel fills it, else nothing. */
function OptionalSlot({
  daemon,
  slot,
  topic,
}: {
  readonly daemon: string;
  readonly slot: string;
  readonly topic: string;
}) {
  return useSlotHasUsablePanels(daemon, slot) ? (
    <PanelSlot daemon={daemon} props={{ topic }} slot={slot} subject={topic} />
  ) : null;
}

function NowBody({ read }: TopicTabPlaceProps) {
  const { topic } = read;
  return (
    <div className="fy-topic__now" data-now="">
      <section className="fy-topic__section">
        <h2 className="fy-topic__label">What is wanted</h2>
        <WorkProse docKey={`topic:${read.id}:premise`} text={topic.premise} />
      </section>
      {topic.context === '' ? null : (
        <section className="fy-topic__section">
          <h2 className="fy-topic__label">Context</h2>
          <WorkProse docKey={`topic:${read.id}:context`} text={topic.context} />
        </section>
      )}
    </div>
  );
}

export const TOPIC_TAB_PLACES: Readonly<Record<TopicTabId, TopicTabPlace>> = {
  now: { label: TOPIC_TAB_LABEL.now, Body: NowBody },
  tasks: {
    label: TOPIC_TAB_LABEL.tasks,
    plugin: 'board',
    Body: ({ daemon, id }) => (
      <SlotTab
        daemon={daemon}
        empty="This machine has no board, so there are no tasks to show."
        slot={AGENDA_TOPIC_TASKS_SLOT}
        topic={id}
      />
    ),
  },
  decisions: {
    label: TOPIC_TAB_LABEL.decisions,
    badge: ({ open }) => {
      const waiting = waitingAgendas(open.agendas).length;
      return waiting > 0 ? (
        <span className="kt-badge" data-count="">
          {waiting}
          {open.more === 'none' ? '' : '+'}
        </span>
      ) : null;
    },
    Body: ({ runtime, id, read, open, stamp, reload }) => (
      <TopicDecisions
        agendas={open.agendas}
        lead={read.lead}
        more={open.more}
        onAnswered={reload}
        runtime={runtime}
        stamp={stamp}
        topic={id}
      />
    ),
  },
  watches: {
    label: TOPIC_TAB_LABEL.watches,
    plugin: 'loops',
    Body: ({ daemon, id }) => (
      <SlotTab daemon={daemon} empty="No watch is running on this topic." slot={AGENDA_TOPIC_WATCHES_SLOT} topic={id} />
    ),
  },
  log: {
    label: TOPIC_TAB_LABEL.log,
    Body: ({ runtime, daemon, id, read }) => (
      <TopicLog
        agendas={read.agendas}
        checks={<OptionalSlot daemon={daemon} slot={AGENDA_TOPIC_CHECKS_SLOT} topic={id} />}
        moreClosed={read.moreClosed}
        runtime={runtime}
        topic={id}
      />
    ),
  },
};
