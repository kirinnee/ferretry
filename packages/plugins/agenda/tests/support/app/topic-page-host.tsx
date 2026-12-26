/**
 * THE AGENDA'S OWN STAND-IN FOR THE TOPIC PAGE. The page is Topics': it reads the topic and hands each slot's panel the props the public
 * contract of the Agenda declares (`contract/topic-slots.ts`). A suite of what the Agenda draws there needs only that: this stand-in reads the
 * topic from the scripted machine (`topic-world.ts`), re-reads it when Asks says something moved, and gives the Agenda's two REAL panels
 * (Decisions in `topics.decisions`, Log in `topics.log`) exactly those props, under tabs that name them. Whatever only the real page does
 * (the head, the tabs' rules, the open items it pages on to, Back) is tested in Topics' own tests, with a stand-in panel there.
 */

import { PanelSlot } from '@ferretry/app';
import type { MoreOpen, TopicReadView } from '@ferretry/core-asks/contract/v2';
import {
  ITEM_TOPIC_PAGE_SLOT,
  TOPIC_DECISIONS_SLOT,
  TOPIC_LOG_SLOT,
  type TopicDecisionsSlotProps,
  type TopicLogSlotProps,
} from '../../../contract/index.ts';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgendaRuntime } from '../../../app/lib/agenda-runtime.ts';
import { createTopicDecisionsPanel, createTopicLogPanel } from '../../../app/views/agenda-topic-panels.tsx';
import { SlotShell, type SlotShellProps } from './slot-shell.tsx';

/** How many open items one read of the topic holds at most: with that many, more may be open behind them. */
const OPEN_READ = 50;

type Tab = 'now' | 'decisions' | 'log';
const TABS: readonly Tab[] = ['now', 'decisions', 'log'];
const WORDS: Readonly<Record<Tab, string>> = { now: 'Now', decisions: 'Decisions', log: 'Log' };

export interface TopicPageHostProps {
  /** The scripted machine (`topic-world.ts`): what the panels read and what this reads the topic through. */
  readonly runtime: AgendaRuntime;
  readonly topic: string;
  /** The tab to open on (default Now). */
  readonly tab?: string | null;
  /** Ignored: kept so a row reads as it did (the real page draws "updated N ago"). */
  readonly now?: number;
  readonly onBack?: () => void;
  /** Panels other plugins place, by slot (the Agenda's two are always there). */
  readonly panels?: SlotShellProps['panels'];
  readonly href?: SlotShellProps['href'];
  readonly off?: SlotShellProps['off'];
}

type Call = {
  readonly call: (route: string, init?: unknown) => Promise<unknown>;
  readonly subscribe?: (event: { readonly name: string }, listener: () => void) => () => void;
};

function Page({ runtime, topic, tab: wanted }: TopicPageHostProps) {
  const client = runtime.client as unknown as Call;
  const [state, setState] = useState<{ read: TopicReadView | null; reads: number }>({ read: null, reads: 0 });
  const [chosen, setChosen] = useState<string | null>(wanted ?? null);
  const live = useRef(topic);
  live.current = topic;
  const load = useCallback(async () => {
    const asked = topic;
    try {
      const read = (await client.call('GET /v1/topics/:id', { params: { id: asked } })) as TopicReadView;
      if (live.current === asked) setState(before => ({ read, reads: before.reads + 1 }));
    } catch {
      // an unreadable topic draws nothing here: that sentence is the page's
    }
  }, [client, topic]);
  useEffect(() => {
    setState({ read: null, reads: 0 });
    void load();
    return client.subscribe?.({ name: 'asks.v2.changed' }, () => void load());
  }, [client, load]);
  useEffect(() => {
    const again = (): void => void load();
    globalThis.addEventListener?.('focus', again);
    return () => globalThis.removeEventListener?.('focus', again);
  }, [load]);

  const { read, reads } = state;
  if (read === null) return null;
  const tab: Tab = TABS.find(each => each === chosen) ?? 'now';
  const open = read.agendas.filter(each => each.state === 'open');
  const more: MoreOpen = open.length >= OPEN_READ ? 'cut' : 'none';
  const decisions: TopicDecisionsSlotProps = {
    topic,
    lead: read.lead,
    agendas: read.agendas,
    more,
    stamp: `${read.etag}:${reads}`,
    onAnswered: () => void load(),
  };
  const log: TopicLogSlotProps = { topic, agendas: read.agendas, moreClosed: read.moreClosed };
  return (
    <div data-topic={topic}>
      <div role="tablist">
        {TABS.map(each => (
          <button
            aria-selected={each === tab}
            data-tab={each}
            key={each}
            onClick={() => setChosen(each)}
            role="tab"
            type="button"
          >
            {WORDS[each]}
          </button>
        ))}
      </div>
      {tab === 'decisions' ? (
        <Slot daemon={runtime.connection.daemonId} name={TOPIC_DECISIONS_SLOT} props={{ ...decisions }} topic={topic} />
      ) : null}
      {tab === 'log' ? (
        <Slot daemon={runtime.connection.daemonId} name={TOPIC_LOG_SLOT} props={{ ...log }} topic={topic} />
      ) : null}
    </div>
  );
}

function Slot({
  name,
  props,
  topic,
  daemon,
}: {
  name: string;
  props: Record<string, unknown>;
  topic: string;
  daemon: string;
}) {
  return <PanelSlot daemon={daemon} props={props} slot={name} subject={topic} />;
}

export function TopicPage({ panels = {}, href, off, ...page }: TopicPageHostProps): ReactNode {
  const placed = useMemo(() => {
    const Decisions = createTopicDecisionsPanel(page.runtime);
    const Log = createTopicLogPanel(page.runtime);
    return {
      [TOPIC_DECISIONS_SLOT]: [{ plugin: 'agenda', id: 'topic-decisions', view: Decisions as never }],
      [TOPIC_LOG_SLOT]: [{ plugin: 'agenda', id: 'topic-log', view: Log as never }],
    };
  }, [page.runtime]);
  return (
    <SlotShell href={href} off={off} panels={{ ...placed, ...panels }}>
      <Page {...page} />
    </SlotShell>
  );
}

/** What Topics draws for a page of a topic inside an item, as a plain stand-in: the page's words, in the slot. */
export const StandInItemTopicPage = (props: Record<string, unknown>): ReactNode => (
  <div data-stand-in-item-topic-page="">{String((props.tab as { body?: string } | undefined)?.body ?? '')}</div>
);

/** A shell with that stand-in in the slot of a page of a topic inside an item, as a machine with Topics on has it. */
export const ItemTopicPageShell = ({
  children,
  off = [],
}: {
  readonly children: ReactNode;
  readonly off?: SlotShellProps['off'];
}) => (
  <SlotShell
    off={off}
    panels={{ [ITEM_TOPIC_PAGE_SLOT]: [{ plugin: 'topics', id: 'item-topic-page', view: StandInItemTopicPage }] }}
  >
    {children}
  </SlotShell>
);
