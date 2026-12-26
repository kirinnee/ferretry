/**
 * THE TOPIC PAGE (Work E16, `/topic/:topic`): one topic as the owner reads it. A header (the topic's words, how long since it moved, and
 * the health line Board draws in its slot), then five tabs, and the topic's own pages beside them:
 *
 *   Now        the topic's own document: what is wanted and the context
 *   <pages>    each tab the topic itself wrote is a tab of its own, right after Now (a `type: data` page draws its views, see
 *              `topic-data-view.tsx`). On a phone the pages are ONE tab, "Pages": a list, a tap opens a page, "All pages" goes back.
 *              Only the open page is drawn. A topic with no pages has none of this and looks as it did.
 *   Tasks      the topic's tasks in the nine Work lanes (Board's panel in `agenda.topic-tasks`)
 *   Decisions  the agendas that wait on the owner, answerable in place (Agenda's panel in `topics.decisions`)
 *   Watches    the watches on the topic's tasks (Loops' panel in `agenda.topic-watches`)
 *   Log        what happened, newest first: the agendas that ended and what the tasks did (Agenda's panel in `topics.log`), then the
 *              checks of the topic's watches (Loops' panel in `agenda.topic-checks`)
 *
 * (The tabs are a table of places, `topic-tab-places.tsx`: this page draws the table and knows nothing of what a tab holds.)
 * Tasks, watches and items are another plugin's: this page offers the slots and draws nothing of theirs. Where the machine says that plugin
 * is switched off its tab is not there, and an old link to it opens Now. The tab is in the address (`?tab=`) so a link and a reload keep it: a built-in tab by its name, a page as
 * `page:<id>` (a page may be called `log`; the two never share a spelling), the phone's list as `pages`.
 */

import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { diffBlocks } from '@ferretry/core-asks/contract/v2';
import { TOPIC_HEALTH_SLOT, type TopicReadView, topicVersions } from '../../contract/index.ts';
import { useOpenAgendas } from '../hooks/use-open-agendas.ts';
import { useTopic } from '../hooks/use-topic.ts';
import { type TopicTabId, updatedAgo } from '../lib/topic-model.ts';
import { pageAddress, PAGES_ADDRESS, readTabAddress, type TopicTabKey, tabAddress } from '../lib/topic-pages.ts';
import type { TopicRuntime } from '../lib/topic-runtime.ts';
import { Button, ChangesSince, changeReads, PanelSlot } from '../shell.ts';
import { TopicTabBody } from './topic-tab-body.tsx';
import { TOPIC_TAB_PLACES, type TopicTabPlaceProps, useTopicTabs } from './topic-tab-places.tsx';

export interface TopicPageProps {
  readonly runtime: TopicRuntime;
  /** The topic's ask id. */
  readonly topic: string;
  /** Leaves the page. None: it stands beside a chat, a part of that page and not a page of its own. */
  readonly onBack?: (() => void) | undefined;
  /** The tab to open on (the address's `?tab=`). */
  readonly tab?: string | null;
  /** Told when the owner picks a tab, so the address can carry it: the value `?tab=` holds (`log`, `page:status`, `pages`). */
  readonly onTab?: (tab: string) => void;
  /** A fixed clock for "updated N ago". */
  readonly now?: number | undefined;
}

/** The page's own box and its way out: a page of its own is the document's main part; beside a chat it is a part of the chat's page. */
function TopicFrame({
  id,
  state,
  onBack,
  children,
}: {
  readonly id: string;
  readonly state?: string;
  readonly onBack: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const Box = onBack === undefined ? 'div' : 'main';
  return (
    <Box className="fy-topic" data-state={state} data-topic={id}>
      {onBack === undefined ? null : (
        <Button onClick={onBack} type="button" variant="quiet">
          Back
        </Button>
      )}
      {children}
    </Box>
  );
}

export function TopicPage({ runtime, topic: id, onBack, tab: wanted = null, onTab, now }: TopicPageProps) {
  const { state, reload } = useTopic(runtime.client, id);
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
      <TopicFrame id={id} onBack={onBack}>
        <p role={state.kind === 'reading' ? 'status' : 'alert'}>
          {state.kind === 'reading'
            ? 'Reading…'
            : state.kind === 'gone'
              ? `There is no topic ${id}.`
              : `Topic ${id} could not be read.`}
        </p>
      </TopicFrame>
    );
  return (
    <ReadyTopic
      chosen={chosen}
      id={id}
      key={`${runtime.daemon}:${id}`}
      now={now}
      onBack={onBack}
      pick={pick}
      reload={reload}
      runtime={runtime}
      topic={state.value}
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
  readonly runtime: TopicRuntime;
  readonly id: string;
  readonly topic: TopicReadView;
  /** The address's `?tab=` as written, or null. */
  readonly chosen: string | null;
  readonly pick: (tab: string) => void;
  readonly reload: () => void;
  readonly onBack: (() => void) | undefined;
  readonly now: number | undefined;
}) {
  const { client, daemon } = runtime;
  const tabs = useTopicTabs(daemon);
  // Changes whenever the topic read moved (an answer, a rewrite, a new round): what each decision draws is read again on it.
  const stamp = `${topic.etag}|${topic.updatedAt}`;
  const open = useOpenAgendas(client, id, topic, stamp);
  const versions = useMemo(() => changeReads(topicVersions(client, id)), [client, id]);
  const updated = updatedAgo([topic.updatedAt], now ?? Date.now());
  const pages = topic.topic.tabs;
  const asked: TopicTabKey = readTabAddress(chosen, pages);
  // A tab whose plugin is switched off on this machine is Now, like a page that is gone.
  const key: TopicTabKey =
    asked.kind === 'built-in' && !tabs.includes(asked.id) ? { kind: 'built-in', id: 'now' } : asked;
  const builtIn = key.kind === 'built-in' ? key.id : null;
  const page = key.kind === 'page' ? pages.find(each => each.id === key.id) : undefined;
  // The built-in tabs before the pages (Now) and after them: a page is a tab "beside Now".
  const [first, ...rest] = tabs;
  const builtInTab = (each: TopicTabId) => (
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
      {TOPIC_TAB_PLACES[each].label}
      {TOPIC_TAB_PLACES[each].badge?.(place)}
    </button>
  );
  const place: TopicTabPlaceProps = { daemon, id, read: topic, open, stamp, reload };
  const Body = builtIn === null ? undefined : TOPIC_TAB_PLACES[builtIn].Body;
  const panelId = key.kind === 'built-in' ? `fy-topic-panel-${key.id}` : `fy-topic-panel-${tabAddress(key)}`;
  return (
    <TopicFrame id={id} onBack={onBack} state={topic.state}>
      <header className="fy-topic__head">
        <h1 className="fy-topic__title">{topic.topic.title}</h1>
        <div className="fy-topic__meta">
          <span>{topic.id}</span>
          {topic.state === 'archived' ? <span data-topic-archived="">archived</span> : null}
          {updated === '' ? null : <span>{updated}</span>}
          <PanelSlot daemon={daemon} props={{ topic: id }} slot={TOPIC_HEALTH_SLOT} subject={id} />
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
        {Body === undefined ? null : <Body key={builtIn} {...place} />}
      </section>
      {/* The one shared control (also on the ask page), after everything above it so its arrival moves nothing. Keyed on the topic's
          etag: it moves on EVERY rewrite (a status tab alone too), so the control looks again and a diff already open closes. */}
      <ChangesSince compare={diffBlocks} id={id} reads={versions} subject={`topic:${id}`} version={topic.etag} />
    </TopicFrame>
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
