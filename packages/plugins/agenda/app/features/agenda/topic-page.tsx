/**
 * THE TOPIC PAGE (Work E16, `/topic/:topic`): one topic as the owner reads it. A header (the topic's words, how long since it moved, and
 * the health line Board draws in its slot), then five tabs:
 *
 *   Now        the topic's own document: what is wanted, the context, its tabs, and what waits on the owner
 *   Tasks      the topic's tasks in the nine Work lanes (Board's panel in `agenda.topic-tasks`)
 *   Decisions  the agendas that wait on the owner, answerable in place
 *   Watches    the watches on the topic's tasks (Loops' panel in `agenda.topic-watches`)
 *   Log        what happened, newest first: the agendas that ended and what the tasks did (card history, Board's one history read),
 *              then the checks of the topic's watches (Loops' panel in `agenda.topic-checks`)
 *
 * Tasks and watches are another plugin's: this page offers the slots and draws nothing of theirs. With neither installed those
 * two tabs say so. The tab is in the address (`?tab=`) so a link and a reload keep it.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  AGENDA_TOPIC_CHECKS_SLOT,
  AGENDA_TOPIC_TASKS_SLOT,
  AGENDA_TOPIC_HEALTH_SLOT,
  AGENDA_TOPIC_WATCHES_SLOT,
} from '../../../contract/slots.ts';
import { useOpenAgendas } from '../../hooks/use-open-agendas.ts';
import { useTopic } from '../../hooks/use-topic.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import {
  parseTopicTab,
  TOPIC_TAB_LABEL,
  TOPIC_TABS,
  type TopicTabId,
  updatedAgo,
  waitingAgendas,
} from '../../lib/topic-model.ts';
import type { TopicReadView } from '../../lib/topic-read.ts';
import { Button, PanelSlot, useSlotHasUsablePanels, WorkProse } from '../../shell.ts';
import { WhatChanged } from '../changes/what-changed.tsx';
import { TopicDecisions } from './topic-decisions.tsx';
import { TopicLog } from './topic-log.tsx';

export interface TopicPageProps {
  readonly runtime: AgendaRuntime;
  /** The topic's ask id. */
  readonly topic: string;
  readonly onBack: () => void;
  /** The tab to open on (the address's `?tab=`). */
  readonly tab?: string | null;
  /** Told when the owner picks a tab, so the address can carry it. */
  readonly onTab?: (tab: TopicTabId) => void;
  /** A fixed clock for "updated N ago". */
  readonly now?: number;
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

function Now({ read }: { readonly read: TopicReadView }) {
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
      {topic.tabs.map(tab => (
        <section className="fy-topic__section kt-panel" data-topic-tab={tab.id} key={tab.id}>
          <h2 className="fy-topic__label">{tab.title}</h2>
          <WorkProse docKey={`topic:${read.id}:tab:${tab.id}`} text={tab.body} />
        </section>
      ))}
    </div>
  );
}

export function TopicPage({ runtime, topic: id, onBack, tab: wanted = null, onTab, now }: TopicPageProps) {
  const { state, reload } = useTopic(runtime, id);
  const [chosen, setChosen] = useState<TopicTabId>(() => parseTopicTab(wanted));
  // The address moved to another `?tab=` on this same mount (Back, Forward, a link): the page follows it.
  useEffect(() => setChosen(parseTopicTab(wanted)), [wanted]);
  const pick = useCallback(
    (next: TopicTabId) => {
      setChosen(next);
      onTab?.(next);
    },
    [onTab],
  );
  if (state.kind !== 'ready')
    return (
      <main className="fy-topic" data-topic={id}>
        <Button onClick={onBack} type="button" variant="quiet">
          Back
        </Button>
        <p role={state.kind === 'reading' ? 'status' : 'alert'}>
          {state.kind === 'reading'
            ? 'Reading…'
            : state.kind === 'gone'
              ? `There is no topic ${id}.`
              : `Topic ${id} could not be read.`}
        </p>
      </main>
    );
  return (
    <ReadyTopic
      chosen={chosen}
      id={id}
      key={`${runtime.connection.daemonId}:${id}`}
      now={now}
      onBack={onBack}
      pick={pick}
      reload={reload}
      runtime={runtime}
      topic={state.topic}
    />
  );
}

/** A topic that was read: its header and tabs. Keyed by machine and topic, so nothing it holds (a loaded Log page, a sent reply) outlives the topic. */
function ReadyTopic({
  runtime,
  id,
  topic,
  chosen,
  pick,
  reload,
  onBack,
  now,
}: {
  readonly runtime: AgendaRuntime;
  readonly id: string;
  readonly topic: TopicReadView;
  readonly chosen: TopicTabId;
  readonly pick: (tab: TopicTabId) => void;
  readonly reload: () => void;
  readonly onBack: () => void;
  readonly now: number | undefined;
}) {
  const daemon = runtime.connection.daemonId;
  // Changes whenever the topic read moved (an answer, a rewrite, a new round): what each decision draws is read again on it.
  const stamp = `${topic.etag}|${topic.updatedAt}`;
  const open = useOpenAgendas(runtime, id, topic, stamp);
  const waiting = waitingAgendas(open.agendas).length;
  const updated = updatedAgo([topic.updatedAt], now ?? Date.now());
  return (
    <main className="fy-topic" data-topic={id} data-state={topic.state}>
      <Button onClick={onBack} type="button" variant="quiet">
        Back
      </Button>
      <header className="fy-topic__head">
        <h1 className="fy-topic__title">{topic.topic.title}</h1>
        <div className="fy-topic__meta">
          <span>{topic.id}</span>
          {topic.state === 'archived' ? <span data-topic-archived="">archived</span> : null}
          {updated === '' ? null : <span>{updated}</span>}
          <PanelSlot daemon={daemon} props={{ topic: id }} slot={AGENDA_TOPIC_HEALTH_SLOT} subject={id} />
        </div>
      </header>
      <div aria-label="Topic" className="fy-topic__tabs" role="tablist">
        {TOPIC_TABS.map(each => (
          <button
            aria-controls={`fy-topic-panel-${each}`}
            aria-selected={chosen === each}
            className="kt-tab"
            data-tab={each}
            id={`fy-topic-tab-${each}`}
            key={each}
            onClick={() => pick(each)}
            role="tab"
            type="button"
          >
            {TOPIC_TAB_LABEL[each]}
            {each === 'decisions' && waiting > 0 ? (
              <span className="kt-badge" data-count="">
                {waiting}
                {open.more === 'none' ? '' : '+'}
              </span>
            ) : null}
          </button>
        ))}
      </div>
      <section
        aria-labelledby={`fy-topic-tab-${chosen}`}
        className="fy-topic__panel"
        id={`fy-topic-panel-${chosen}`}
        role="tabpanel"
      >
        {chosen === 'now' ? <Now read={topic} /> : null}
        {chosen === 'tasks' ? (
          <SlotTab
            daemon={daemon}
            empty="This machine has no board, so there are no tasks to show."
            slot={AGENDA_TOPIC_TASKS_SLOT}
            topic={id}
          />
        ) : null}
        {chosen === 'decisions' ? (
          <TopicDecisions
            agendas={open.agendas}
            lead={topic.lead}
            more={open.more}
            onAnswered={reload}
            runtime={runtime}
            stamp={stamp}
            topic={id}
          />
        ) : null}
        {chosen === 'watches' ? (
          <SlotTab
            daemon={daemon}
            empty="No watch is running on this topic."
            slot={AGENDA_TOPIC_WATCHES_SLOT}
            topic={id}
          />
        ) : null}
        {chosen === 'log' ? (
          <TopicLog
            agendas={topic.agendas}
            checks={<OptionalSlot daemon={daemon} slot={AGENDA_TOPIC_CHECKS_SLOT} topic={id} />}
            moreClosed={topic.moreClosed}
            runtime={runtime}
            topic={id}
          />
        ) : null}
      </section>
      {/* The one shared control (also on the ask page), after everything above it so its arrival moves nothing. Keyed on the topic's
          etag: it moves on EVERY rewrite (a status tab alone too), so the control looks again and a diff already open closes. */}
      <WhatChanged id={id} kind="topic" runtime={runtime} version={topic.etag} />
    </main>
  );
}
