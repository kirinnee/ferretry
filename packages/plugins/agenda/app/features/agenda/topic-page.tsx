/**
 * THE TOPIC PAGE (Work E16, `/topic/:topic`): one topic as the owner reads it. A header (the topic's words, how long since it moved, and
 * the health line Board draws in its slot), then five tabs, and the topic's own pages beside them:
 *
 *   Now        the topic's own document: what is wanted and the context
 *   <pages>    each tab the topic itself wrote is a tab of its own, right after Now (a `type: data` page draws its views, see
 *              `topic-data-view.tsx`). On a phone the pages are ONE tab, "Pages": a list, a tap opens a page, "All pages" goes back.
 *              Only the open page is drawn. A topic with no pages has none of this and looks as it did.
 *   Tasks      the topic's tasks in the nine Work lanes (Board's panel in `agenda.topic-tasks`)
 *   Decisions  the agendas that wait on the owner, answerable in place
 *   Watches    the watches on the topic's tasks (Loops' panel in `agenda.topic-watches`)
 *   Log        what happened, newest first: the agendas that ended and what the tasks did (card history, Board's one history read),
 *              then the checks of the topic's watches (Loops' panel in `agenda.topic-checks`)
 *
 * Tasks and watches are another plugin's: this page offers the slots and draws nothing of theirs. With neither installed those
 * two tabs say so. The tab is in the address (`?tab=`) so a link and a reload keep it: a built-in tab by its name, a page as
 * `page:<id>` (a page may be called `log`; the two never share a spelling), the phone's list as `pages`.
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
import { TOPIC_TAB_LABEL, TOPIC_TABS, updatedAgo, waitingAgendas } from '../../lib/topic-model.ts';
import { pageAddress, PAGES_ADDRESS, readTabAddress, type TopicTabKey, tabAddress } from '../../lib/topic-pages.ts';
import type { TopicReadView } from '../../lib/topic-read.ts';
import { Button, PanelSlot, useSlotHasUsablePanels, WorkProse } from '../../shell.ts';
import { WhatChanged } from '../changes/what-changed.tsx';
import { TopicDecisions } from './topic-decisions.tsx';
import { TopicLog } from './topic-log.tsx';
import { TopicTabBody } from './topic-tab-body.tsx';

export interface TopicPageProps {
  readonly runtime: AgendaRuntime;
  /** The topic's ask id. */
  readonly topic: string;
  readonly onBack: () => void;
  /** The tab to open on (the address's `?tab=`). */
  readonly tab?: string | null;
  /** Told when the owner picks a tab, so the address can carry it: the value `?tab=` holds (`log`, `page:status`, `pages`). */
  readonly onTab?: (tab: string) => void;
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
    </div>
  );
}

export function TopicPage({ runtime, topic: id, onBack, tab: wanted = null, onTab, now }: TopicPageProps) {
  const { state, reload } = useTopic(runtime, id);
  // What the address says, as written: read against the topic's pages when it is drawn (a page that was since removed is Now).
  const [chosen, setChosen] = useState<string | null>(wanted);
  // The address moved to another `?tab=` on this same mount (Back, Forward, a link): the page follows it.
  useEffect(() => setChosen(wanted), [wanted]);
  const pick = useCallback(
    (next: string) => {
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
  /** The address's `?tab=` as written, or null. */
  readonly chosen: string | null;
  readonly pick: (tab: string) => void;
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
  const pages = topic.topic.tabs;
  const key: TopicTabKey = readTabAddress(chosen, pages);
  const builtIn = key.kind === 'built-in' ? key.id : null;
  const page = key.kind === 'page' ? pages.find(each => each.id === key.id) : undefined;
  // The built-in tabs before the pages (Now) and after them: a page is a tab "beside Now".
  const [first, ...rest] = TOPIC_TABS;
  const builtInTab = (each: (typeof TOPIC_TABS)[number]) => (
    <button
      aria-controls={`fy-topic-panel-${each}`}
      aria-selected={builtIn === each}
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
  );
  const panelId = key.kind === 'built-in' ? `fy-topic-panel-${key.id}` : `fy-topic-panel-${tabAddress(key)}`;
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
        {first === undefined ? null : builtInTab(first)}
        {pages.length === 0 ? null : (
          <>
            {/* On a wide screen each page is a tab of its own; on a phone one tab, "Pages", opens the list (the stylesheet shows one or the other). */}
            {pages.map(each => (
              <button
                aria-controls={`fy-topic-panel-${pageAddress(each.id)}`}
                aria-selected={key.kind === 'page' && key.id === each.id}
                className="kt-tab fy-topic__page-tab"
                data-page-tab={each.id}
                id={`fy-topic-tab-${pageAddress(each.id)}`}
                key={each.id}
                onClick={() => pick(pageAddress(each.id))}
                role="tab"
                type="button"
              >
                {each.title}
              </button>
            ))}
            <button
              aria-controls={`fy-topic-panel-${PAGES_ADDRESS}`}
              aria-selected={key.kind === 'page' || key.kind === 'list'}
              className="kt-tab fy-topic__pages-tab"
              data-tab={PAGES_ADDRESS}
              id={`fy-topic-tab-${PAGES_ADDRESS}`}
              onClick={() => pick(PAGES_ADDRESS)}
              role="tab"
              type="button"
            >
              Pages
              <span className="kt-badge" data-count="">
                {pages.length}
              </span>
            </button>
          </>
        )}
        {rest.map(builtInTab)}
      </div>
      <section
        aria-labelledby={
          key.kind === 'page'
            ? `fy-topic-tab-${pageAddress(key.id)}`
            : `fy-topic-tab-${key.kind === 'list' ? PAGES_ADDRESS : key.id}`
        }
        className="fy-topic__panel"
        data-page={page?.id}
        id={panelId}
        role="tabpanel"
      >
        {key.kind === 'list' || page !== undefined ? (
          <PagesPanel
            docKey={`topic:${topic.id}`}
            onAll={() => pick(PAGES_ADDRESS)}
            onOpen={each => pick(pageAddress(each))}
            page={page}
            pages={pages}
          />
        ) : null}
        {builtIn === 'now' ? <Now read={topic} /> : null}
        {builtIn === 'tasks' ? (
          <SlotTab
            daemon={daemon}
            empty="This machine has no board, so there are no tasks to show."
            slot={AGENDA_TOPIC_TASKS_SLOT}
            topic={id}
          />
        ) : null}
        {builtIn === 'decisions' ? (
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
        {builtIn === 'watches' ? (
          <SlotTab
            daemon={daemon}
            empty="No watch is running on this topic."
            slot={AGENDA_TOPIC_WATCHES_SLOT}
            topic={id}
          />
        ) : null}
        {builtIn === 'log' ? (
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

/**
 * The topic's own pages in the panel: the list (the phone's "Pages" tab, or a link to `?tab=pages`), or ONE page with its title. "All pages"
 * goes back to the list and is only shown where the pages are one tab (a phone); a wide screen has each page as a tab of its own. Only the
 * open page is drawn: the others are a title in a list.
 */
function PagesPanel({
  pages,
  page,
  docKey,
  onOpen,
  onAll,
}: {
  readonly pages: TopicReadView['topic']['tabs'];
  readonly page: TopicReadView['topic']['tabs'][number] | undefined;
  readonly docKey: string;
  readonly onOpen: (id: string) => void;
  readonly onAll: () => void;
}) {
  if (page === undefined)
    return (
      <ul aria-label="Pages of this topic" className="fy-topic__pagelist" data-page-list="">
        {pages.map(each => (
          <li key={each.id}>
            <button
              className="fy-topic__pagelink"
              data-open-page={each.id}
              onClick={() => onOpen(each.id)}
              type="button"
            >
              <span>{each.title}</span>
              <small>{each.type === 'data' ? 'Data' : each.type}</small>
            </button>
          </li>
        ))}
      </ul>
    );
  return (
    <div className="fy-topic__page" data-page-open={page.id}>
      <Button className="fy-topic__all-pages" onClick={onAll} type="button" variant="quiet">
        All pages
      </Button>
      <h2 className="fy-topic__page-title">{page.title}</h2>
      <TopicTabBody docKey={docKey} key={page.id} tab={page} tabs={pages} />
    </div>
  );
}
