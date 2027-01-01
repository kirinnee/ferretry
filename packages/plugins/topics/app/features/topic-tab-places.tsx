/**
 * THE TABS OF A TOPIC PAGE, EACH A PLACE OF ITS OWN (topics-plugin/PLAN.md step 5). The page draws its tab list and its panel FROM this
 * table and knows nothing of what a tab holds: a tab is a label, an optional badge and a body, all given the same small props. Only Now is
 * this plugin's own; the others are slots that Agenda (Decisions, Log), Board (Tasks) and Loops (Watches, the checks under the Log) fill.
 */

import type { ReactNode } from 'react';
import {
  type AgendaSummaryRead,
  isWaiting,
  type MoreOpen,
  TOPIC_CHECKS_SLOT,
  TOPIC_DECISIONS_SLOT,
  TOPIC_LOG_SLOT,
  TOPIC_TASKS_SLOT,
  TOPIC_WATCHES_SLOT,
  type TopicDecisionsSlotProps,
  type TopicLogSlotProps,
  type TopicReadView,
} from '../../contract/index.ts';
import { TOPIC_TABS, type TopicTabId } from '../lib/topic-model.ts';
import { TopicReferences } from './topic-references.tsx';
import { PanelSlot, SegmentSign, segmentById, usePluginOff, useSlotHasUsablePanels, WorkProse } from '../shell.ts';

/** What a tab of a topic is given: the topic as it was read, the items open on it, and the one thing a body may ask the page to do. */
export interface TopicTabPlaceProps {
  readonly daemon: string;
  /** The topics half's client (the fleet reader of `:ferret` and `@file` reads through it). */
  readonly client?: object | undefined;
  /** The topic's ask id. */
  readonly id: string;
  readonly read: TopicReadView;
  readonly open: { readonly agendas: readonly AgendaSummaryRead[]; readonly more: MoreOpen };
  /** Changes whenever the topic read moved: what each decision draws is read again on it. */
  readonly stamp: string;
  /** Reads the topic again (after an answer). */
  readonly reload: () => void;
}

type TabPlugin = 'agenda' | 'board' | 'loops';

/** One tab: its words, the badge beside them (nothing when there is none) and what its panel draws. */
interface TopicTabPlace {
  readonly label: string;
  /** The plugins that draw it: where the machine says all of them are switched off there is no such tab. None: the topic's own. */
  readonly plugins?: readonly TabPlugin[];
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

const wanted = segmentById('wanted');
const around = segmentById('around');

function NowBody({ daemon, client, read }: TopicTabPlaceProps) {
  const { topic } = read;
  // The tab every topic opens on: its words get the chat's readers too, scoped to the topic's lead (the same wrapper as a page tab).
  return (
    <TopicReferences client={client} daemon={daemon} lead={read.lead}>
      <div className="fy-topic__now" data-now="">
        <section className="fy-topic__section" data-seg={wanted.id}>
          <h2 className="fy-topic__label">
            <SegmentSign segment={wanted} />
            {wanted.name}
          </h2>
          <WorkProse by="ferret" docKey={`topic:${read.id}:premise`} text={topic.premise} />
        </section>
        {topic.context === '' ? null : (
          <section className="fy-topic__section" data-seg={around.id}>
            <h2 className="fy-topic__label">
              <SegmentSign segment={around} />
              {around.name}
            </h2>
            <WorkProse by="ferret" docKey={`topic:${read.id}:context`} text={topic.context} />
          </section>
        )}
      </div>
    </TopicReferences>
  );
}

function DecisionsBody({ daemon, id, read, open, stamp, reload }: TopicTabPlaceProps) {
  const props: TopicDecisionsSlotProps = {
    topic: id,
    lead: read.lead,
    agendas: open.agendas,
    more: open.more,
    stamp,
    onAnswered: reload,
  };
  return <PanelSlot daemon={daemon} props={{ ...props }} slot={TOPIC_DECISIONS_SLOT} subject={id} />;
}

/**
 * The Log is Agenda's panel, with the watches' checks under it; where the machine says Agenda is off, the checks are what is left of it. Asked
 * of the machine, not of the slot: while its plugins are read again the Log and its loaded pages stay.
 */
function LogBody({ daemon, id, read }: TopicTabPlaceProps) {
  const agendaOff = usePluginOff(daemon, 'agenda');
  const props: TopicLogSlotProps = { topic: id, agendas: read.agendas, moreClosed: read.moreClosed };
  return agendaOff ? (
    <PanelSlot daemon={daemon} props={{ topic: id }} slot={TOPIC_CHECKS_SLOT} subject={id} />
  ) : (
    <PanelSlot daemon={daemon} props={{ ...props }} slot={TOPIC_LOG_SLOT} subject={id} />
  );
}

export const TOPIC_TAB_PLACES: Readonly<Record<TopicTabId, TopicTabPlace>> = {
  now: { label: 'Now', Body: NowBody },
  tasks: {
    label: 'Tasks',
    plugins: ['board'],
    Body: ({ daemon, id }) => (
      <SlotTab
        daemon={daemon}
        empty="This machine has no board, so there are no tasks to show."
        slot={TOPIC_TASKS_SLOT}
        topic={id}
      />
    ),
  },
  decisions: {
    label: 'Decisions',
    plugins: ['agenda'],
    badge: ({ open }) => {
      const waiting = open.agendas.filter(isWaiting).length;
      return waiting > 0 ? (
        <span className="kt-badge" data-count="">
          {waiting}
          {open.more === 'none' ? '' : '+'}
        </span>
      ) : null;
    },
    Body: DecisionsBody,
  },
  watches: {
    label: 'Watches',
    plugins: ['loops'],
    Body: ({ daemon, id }) => (
      <SlotTab daemon={daemon} empty="No watch is running on this topic." slot={TOPIC_WATCHES_SLOT} topic={id} />
    ),
  },
  // The items' log is Agenda's and the checks under it are Loops': the tab is there while either is.
  log: { label: 'Log', plugins: ['agenda', 'loops'], Body: LogBody },
};

/**
 * The tabs this machine's topic has, in their order. ONE rule for every tab: it is left out only where the machine SAYS that each plugin
 * that draws it is off (an empty tab would speak of a part that is switched off); nothing blinks away while the machine is still read.
 */
export function useTopicTabs(daemon: string): readonly TopicTabId[] {
  const off: Readonly<Record<TabPlugin, boolean>> = {
    agenda: usePluginOff(daemon, 'agenda'),
    board: usePluginOff(daemon, 'board'),
    loops: usePluginOff(daemon, 'loops'),
  };
  return TOPIC_TABS.filter(tab => {
    const { plugins } = TOPIC_TAB_PLACES[tab];
    return plugins === undefined || !plugins.every(plugin => off[plugin]);
  });
}
