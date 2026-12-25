/**
 * WHAT AGENDA DRAWS ON A TOPIC'S PAGE (Topics' slots): the Decisions tab (`topics.decisions`), the items that wait on the owner, answered
 * where they stand, and the Log tab (`topics.log`), how the topic's items ended and what its tasks did. The page has read the topic and
 * hands both what it read; this half reads only what is its own.
 */

import type { ClosedCursor } from '@ferretry/core-asks/contract/v2';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { isTopicDecisionsSlotProps, isTopicLogSlotProps, TOPIC_CHECKS_SLOT } from '@ferretry/plugin-topics/contract';
import { TopicDecisions } from '../features/agenda/topic-decisions.tsx';
import { TopicLog } from '../features/agenda/topic-log.tsx';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { PanelSlot, useSlotHasUsablePanels } from '../shell.ts';

/** The checks of the topic's watches, when somebody draws them (Loops). */
function Checks({ daemon, topic }: { readonly daemon: string; readonly topic: string }) {
  return useSlotHasUsablePanels(daemon, TOPIC_CHECKS_SLOT) ? (
    <PanelSlot daemon={daemon} props={{ topic }} slot={TOPIC_CHECKS_SLOT} subject={topic} />
  ) : null;
}

export const createTopicDecisionsPanel = (runtime: AgendaRuntime) =>
  function TopicDecisionsPanel(props: PanelProps) {
    if (!isTopicDecisionsSlotProps(props)) return null;
    return (
      <TopicDecisions
        agendas={props.agendas}
        key={props.topic}
        lead={props.lead}
        more={props.more}
        onAnswered={props.onAnswered}
        runtime={runtime}
        stamp={props.stamp}
        topic={props.topic}
      />
    );
  };

export const createTopicLogPanel = (runtime: AgendaRuntime) =>
  function TopicLogPanel(props: PanelProps) {
    if (!isTopicLogSlotProps(props)) return null;
    return (
      <TopicLog
        agendas={props.agendas}
        checks={<Checks daemon={runtime.connection.daemonId} topic={props.topic} />}
        key={props.topic}
        moreClosed={props.moreClosed as ClosedCursor | undefined}
        runtime={runtime}
        topic={props.topic}
      />
    );
  };
