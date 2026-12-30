/**
 * THE TOPIC PAGE (Work E16, `/topic/:topic`): one topic as the owner reads it. A header (the topic's words, how long since it moved, and
 * the health line Board draws in its slot), then one row of tabs, the row an agenda item has too (`PageTabs`), with only what the topic holds:
 *
 *   Now        the topic's own document: what is wanted and the context
 *   <pages>    each tab the topic itself wrote is a tab of its own, right after Now (a `type: data` page draws its views, see
 *              `topic-data-view.tsx`). What does not fit the row is behind its "More". Only the open page is drawn.
 *   Tasks      the topic's tasks in the nine Work lanes (Board's panel in `agenda.topic-tasks`)
 *   Decisions  the agendas that wait on the owner, answerable in place (Agenda's panel in `topics.decisions`)
 *   Watches    the watches on the topic's tasks (Loops' panel in `agenda.topic-watches`)
 *   Log        what happened, newest first: the agendas that ended and what the tasks did (Agenda's panel in `topics.log`), then the
 *              checks of the topic's watches (Loops' panel in `agenda.topic-checks`)
 *
 * (The tabs are a table of places, `topic-tab-places.tsx`: this page draws the table and knows nothing of what a tab draws.) A tab with nothing
 * in it is not there, and a topic with nothing but Now has no row at all; a link to an empty tab still opens it, and it says so.
 * Tasks, watches and items are another plugin's: this page offers the slots and draws nothing of theirs. Where the machine says that plugin
 * is switched off its tab is not there, and an old link to it opens Now. The tab is in the address (`?tab=`) so a link and a reload keep it: a built-in tab by its name, a page as
 * `page:<id>` (a page may be called `log`; the two never share a spelling).
 */

import { type ReactNode, useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  diffBlocks,
  groupMembers,
  groupOf,
  groupSpoken,
  groupTabLabel,
  groupTabs,
  pageToOpen,
  topicReference,
} from '@ferretry/core-asks/contract/v2';
import {
  TOPIC_HEALTH_SLOT,
  TOPIC_NOTES_SLOT,
  type TopicHealthSlotProps,
  type TopicHolds,
  type TopicReadView,
  topicVersions,
} from '../../contract/index.ts';
import { pagesReadOf } from '../lib/topic-page-reads.ts';
import { useOpenAgendas } from '../hooks/use-open-agendas.ts';
import { useTopic } from '../hooks/use-topic.ts';
import { heldTabs, type TopicTabId, updatedAgo } from '../lib/topic-model.ts';
import { pageAddress, readTabAddress, type TopicTabKey, tabAddress } from '../lib/topic-pages.ts';
import { useQuoteTo } from '../lib/topic-quote-to.ts';
import type { TopicRuntime } from '../lib/topic-runtime.ts';
import {
  Button,
  ChangesSince,
  changeReads,
  GroupArrow,
  ItemNumber,
  PageGroupList,
  PageTabs,
  PanelSlot,
  pagePanelId,
  pageTabId,
  type QuoteTo,
  useQuoteSource,
  type ShownText,
  ShownTextProvider,
} from '../shell.ts';
import { TopicTabBody } from './topic-tab-body.tsx';
import { TopicTidyLine } from './topic-tidy-line.tsx';
import { TopicWordPress } from './topic-word.tsx';
import { TOPIC_TAB_PLACES, type TopicTabPlaceProps, useTopicTabs } from './topic-tab-places.tsx';

export interface TopicPageProps {
  readonly runtime: TopicRuntime;
  /** The topic's ask id. */
  readonly topic: string;
  /** Leaves the page. None: it stands beside a chat, a part of that page and not a page of its own. */
  readonly onBack?: (() => void) | undefined;
  /** Leads to the list this topic stands in: an arrow before its title, no line of its own. */
  readonly onList?: (() => void) | undefined;
  /** Opens another topic (the end of the chain a joined topic leads to). None: no link is drawn. */
  readonly onOpenTopic?: ((topic: string) => void) | undefined;
  /** The tab to open on (the address's `?tab=`). */
  readonly tab?: string | null;
  /** Told when the owner picks a tab, so the address can carry it: the value `?tab=` holds (`log`, `page:status`). */
  readonly onTab?: (tab: string) => void;
  /** A fixed clock for "updated N ago". */
  readonly now?: number | undefined;
}

/** The title with the arrow to the list before it; a topic that is not read yet has the arrow all the same. */
function TitleLine({ onList, children }: { readonly onList: (() => void) | undefined; readonly children: ReactNode }) {
  if (onList === undefined) return <>{children}</>;
  return (
    <div className="fy-topic__line">
      <Button
        aria-label="Back to the topics"
        className="fy-topic__toList"
        data-ferret-topics-list=""
        onClick={onList}
        type="button"
        variant="quiet"
      >
        <span aria-hidden="true">←</span>
      </Button>
      {children}
    </div>
  );
}

/** The page's own box and its way out: a page of its own is the document's main part; beside a chat it is a part of the chat's page. */
function TopicFrame({
  daemon,
  id,
  state,
  shown,
  to,
  onBack,
  children,
}: {
  readonly daemon: string | undefined;
  readonly id: string;
  readonly state?: string;
  /** What the page shows, for the words that explain its texts (read once for the page). */
  readonly shown?: ShownText;
  /** The ferret words marked here go to when no message box is in front (see `useQuoteTo`); none: they are copied. */
  readonly to?: QuoteTo | undefined;
  readonly onBack: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const Box = onBack === undefined ? 'div' : 'main';
  const quoted = useQuoteSource(daemon === undefined ? undefined : { daemon, token: topicReference(id), to });
  return (
    <div className="fy-topic-box" ref={quoted}>
      <Box className="fy-topic" data-state={state} data-topic={id}>
        {onBack === undefined ? null : (
          <Button className="fy-topic__back" onClick={onBack} type="button" variant="quiet">
            Back
          </Button>
        )}
        <ShownTextProvider shown={shown}>{children}</ShownTextProvider>
      </Box>
    </div>
  );
}

export function TopicPage({
  runtime,
  topic: id,
  onBack,
  onList,
  onOpenTopic,
  tab: wanted = null,
  onTab,
  now,
}: TopicPageProps) {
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
      <TopicFrame daemon={runtime.daemon} id={id} onBack={onBack}>
        <TitleLine onList={onList}>
          <p role={state.kind === 'reading' ? 'status' : 'alert'}>
            {state.kind === 'reading'
              ? 'Reading…'
              : state.kind === 'gone'
                ? `There is no topic ${id}.`
                : `Topic ${id} could not be read.`}
          </p>
        </TitleLine>
      </TopicFrame>
    );
  return (
    <ReadyTopic
      chosen={chosen}
      id={id}
      key={`${runtime.daemon}:${id}`}
      now={now}
      onBack={onBack}
      onList={onList}
      onOpenTopic={onOpenTopic}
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
  onList,
  onOpenTopic,
  now,
}: {
  readonly onOpenTopic: ((topic: string) => void) | undefined;
  readonly runtime: TopicRuntime;
  readonly id: string;
  readonly topic: TopicReadView;
  /** The address's `?tab=` as written, or null. */
  readonly chosen: string | null;
  readonly pick: (tab: string) => void;
  readonly reload: () => void;
  readonly onBack: (() => void) | undefined;
  readonly onList: (() => void) | undefined;
  readonly now: number | undefined;
}) {
  const { client, daemon } = runtime;
  const to = useQuoteTo(client, daemon, topic.lead);
  const base = useId();
  const tabs = useTopicTabs(daemon);
  // What only the board knows of the topic, as its health line says it; nothing until it has.
  const [holds, setHolds] = useState<TopicHolds>();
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
  const place: TopicTabPlaceProps = { daemon, client, id, read: topic, open, stamp, reload };
  const Body = builtIn === null ? undefined : TOPIC_TAB_PLACES[builtIn].Body;
  const current = tabAddress(key);
  const row = heldTabs({ tabs, open: builtIn, read: topic, agendas: open.agendas, more: open.more, holds });
  const builtInTab = (each: TopicTabId) => {
    const { label, badge } = TOPIC_TAB_PLACES[each];
    return { key: each, title: label, badge: badge?.(place) };
  };
  // The topic's own pages stand right after Now.
  const [first = 'now', ...rest] = row;
  // A tab written "Plan / Costs" lies under "Plan": one tab for the group, its list under it. A press opens the page last read there.
  const read = useMemo(() => pagesReadOf(daemon, id), [daemon, id]);
  const [listed, setListed] = useState<string | undefined>();
  const openPage = key.kind === 'page' ? key.id : undefined;
  const groups = groupTabs(pages);
  const pageEntries = groups.map(each => {
    if (each.kind === 'flat') return { key: pageAddress(each.tab.id), title: each.tab.title };
    const inside = openPage !== undefined && groupMembers(each).some(member => member.id === openPage);
    const target = pageToOpen(each, inside ? openPage : read.get(each.name));
    return {
      key: pageAddress(target.id),
      title: groupTabLabel(each, inside ? openPage : undefined),
      spoken: groupSpoken(each, inside ? openPage : undefined),
      badge: <GroupArrow />,
    };
  });
  const pageTabs = [builtInTab(first), ...pageEntries, ...rest.map(builtInTab)];
  const listedGroup =
    listed === undefined ? undefined : groups.find(each => each.kind === 'group' && each.name.toLowerCase() === listed);
  const pickTab = (next: string, how: 'press' | 'key' = 'press'): void => {
    const pageId = next.startsWith('page:') ? next.slice(5) : undefined;
    const group = pageId === undefined ? undefined : groupOf(pages, pageId);
    if (group !== undefined && pageId !== undefined) {
      read.set(group.name, pageId);
      // The list opens on a PRESS only: an arrow key along the tabs opens the page and leaves the focus on the tab.
      setListed(how === 'press' ? group.name.toLowerCase() : undefined);
    } else setListed(undefined);
    pick(next);
  };
  const chooseIn = (pageId: string): void => {
    const group = groupOf(pages, pageId);
    if (group !== undefined) read.set(group.name, pageId);
    setListed(undefined);
    pick(pageAddress(pageId));
  };
  /** The id of the tab the list hangs under (looked up by the list itself once the tab is in the page). */
  const anchorId = (): string | undefined => {
    const group = listedGroup;
    if (group === undefined || group.kind !== 'group') return undefined;
    const inside = openPage !== undefined && groupMembers(group).some(member => member.id === openPage);
    return pageTabId(base, pageAddress(pageToOpen(group, inside ? openPage : read.get(group.name)).id));
  };
  return (
    <TopicFrame daemon={daemon} id={id} onBack={onBack} shown={{ topic: id, stamp }} state={topic.state} to={to}>
      <header className="fy-topic__head">
        <TitleLine onList={onList}>
          <div className="fy-topic__headline">
            <h1 className="fy-topic__title">{topic.topic.title}</h1>
            <ItemNumber
              facts={{ stands: topic.state === 'archived' ? 'Archived' : 'Open' }}
              kind="topic"
              text={topicReference(id)}
            />
          </div>
        </TitleLine>
        <TopicTidyLine id={id} onChanged={reload} onOpenTopic={onOpenTopic} runtime={runtime} topic={topic} />
        {topic.goal === undefined ? null : (
          <p className="fy-topic__goal" data-topic-goal="">
            <span className="fy-topic__goalWord">Goal:</span> {topic.goal}
          </p>
        )}
        <div className="fy-topic__meta">
          {topic.state === 'archived' ? <span data-topic-archived="">archived</span> : null}
          {updated === '' ? null : <span>{updated}</span>}
          <PanelSlot
            daemon={daemon}
            props={{ ...({ topic: id, onHolds: setHolds } satisfies TopicHealthSlotProps) }}
            slot={TOPIC_HEALTH_SLOT}
            subject={id}
          />
        </div>
        <TopicWordPress id={id} onChanged={reload} runtime={runtime} topic={topic} />
        {/* Short notes about the whole topic from any plugin; nothing stands here where none has one. */}
        <PanelSlot daemon={daemon} props={{ stamp }} quietWhenOff slot={TOPIC_NOTES_SLOT} subject={id} />
      </header>
      <PageTabs
        base={base}
        current={current}
        label="Pages of this topic"
        marker="data-tab"
        onPick={pickTab}
        tabs={pageTabs}
      />
      {listedGroup === undefined || listedGroup.kind !== 'group' ? null : (
        <PageGroupList
          anchorId={anchorId()}
          group={listedGroup}
          onChoose={chooseIn}
          onClose={() => setListed(undefined)}
          openId={openPage}
        />
      )}
      <section
        className="fy-topic__panel"
        data-page={page?.id}
        id={pagePanelId(base)}
        {...(pageTabs.length < 2 ? {} : { 'aria-labelledby': pageTabId(base, current), role: 'tabpanel' })}
      >
        {page === undefined ? null : (
          <div className="fy-topic__page" data-page-open={page.id}>
            <TopicTabBody
              client={runtime.client}
              daemon={daemon}
              docKey={`topic:${topic.id}`}
              key={page.id}
              lead={topic.lead}
              tab={page}
              tabs={pages}
            />
          </div>
        )}
        {Body === undefined ? null : <Body key={builtIn} {...place} />}
      </section>
      {/* The one shared control (also on the ask page), after everything above it so its arrival moves nothing. Keyed on the topic's
          etag: it moves on EVERY rewrite (a status tab alone too), so the control looks again and a diff already open closes. */}
      <ChangesSince compare={diffBlocks} id={id} reads={versions} subject={`topic:${id}`} version={topic.etag} />
    </TopicFrame>
  );
}
