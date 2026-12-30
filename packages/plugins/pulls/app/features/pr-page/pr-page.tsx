import { type DaemonFerretScope, LinkPlaceProvider, QuoteSource, useRead } from '@ferretry/app';
import { ExternalLink, Loading, UnderlineTabs, useDiffView } from '@ferretry/app/ui';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { budgetSentence, PullsChanged, type PullPage } from '../../../contract/index.ts';
import { CiTab as CiRunsTab } from '../ci-run/ci-runs-list.tsx';
import { type PullAddress, type PullsClient, pullParams, pullsApi, reasonOf } from '../../lib/client.ts';
import { changesThisPull } from '../../lib/live.ts';
import { useGoTo } from '../../lib/go-to.ts';
import type { ThingPlace } from '../../lib/thing.ts';
import { useEnqueueSend } from '../../lib/enqueue-send.ts';
import { ComposeDock, ReviewButton } from '../compose/index.ts';
import { keptKey } from '../compose/kept-words.ts';
import { CiTab } from './ci-tab.tsx';
import { pullQuoteSource } from './pull-quote-source.ts';
import { Conversation } from './conversation.tsx';
import { NarrowFrame } from '../diff/use-wide.ts';
import { FilesTab } from './files-tab.tsx';
import { localTime } from './format.ts';
import { PullHeader, PullHeaderCompact } from './header.tsx';
import { MergeBar } from '../merge/merge-bar.tsx';
import { canOfferMerge } from '../merge/merge-model.ts';
import { findPlace, placeKey } from './place.ts';
import { PageBar, pageWidth, SideBar } from './way-back.tsx';

export type PullTab = 'conversation' | 'files' | 'ci';
type TabId = PullTab;

/** What the page knows: nothing yet, a page (maybe stale after a failed refresh), a pause, or why it could not read. */
type Reading =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'paused'; readonly until: string; readonly page?: PullPage }
  | { readonly status: 'ready'; readonly page: PullPage; readonly stale?: string };

/**
 * Reads the page, and again when asked or when the daemon saw THIS pull request change (its `pulls.changed` event names the
 * PR, so another PR's change reads nothing). `changes` counts those, so the diff and threads below read again too.
 * A failed refresh keeps the page it had and says so.
 */
function useReading(
  client: PullsClient,
  address: PullAddress,
): { reading: Reading; refresh: () => void; changes: number } {
  const api = pullsApi(client);
  const [changes, setChanges] = useState(0);
  const { project, owner, name, number } = address;
  const { value, error, refresh } = useRead(
    call => api.page({ params: pullParams({ project, owner, name, number }), ...call }),
    [api, project, owner, name, number],
  );
  useEffect(
    () =>
      client.subscribe?.(PullsChanged, payload => {
        if (!changesThisPull(payload, { project, owner, name, number })) return;
        setChanges(count => count + 1);
        void refresh();
      }),
    [client, project, owner, name, number, refresh],
  );
  // The last page this pull request showed, for a pause that comes after it (never another pull request's).
  const shown = useRef<{ readonly key: string; readonly page: PullPage } | undefined>(undefined);
  const key = JSON.stringify([project, owner, name, number]);
  if (value?.kind === 'page') shown.current = { key, page: value };
  const last = shown.current?.key === key ? shown.current.page : undefined;
  const reading: Reading =
    value?.kind === 'page'
      ? error === undefined
        ? { status: 'ready', page: value }
        : { status: 'ready', page: value, stale: reasonOf(error) }
      : error !== undefined
        ? { status: 'failed', message: reasonOf(error) }
        : value === undefined
          ? { status: 'loading' }
          : { status: 'paused', until: value.until, ...(last === undefined ? {} : { page: last }) };
  return { reading, refresh: useCallback(() => void refresh(), [refresh]), changes };
}

function Pause({ until }: { readonly until: string }) {
  return (
    <p className="kt-panel m-0 p-panel text-meta text-warn" data-pull-paused="" role="status">
      {budgetSentence(localTime(until))}. Nothing is read until then; Refresh tries again.
    </p>
  );
}

/** What a link to a place of this pull request says while that place cannot be found: where it is for sure. */
function NotHere({ at, url }: { readonly at: ThingPlace; readonly url: string }) {
  return (
    <p className="m-0 text-meta text-warn" data-pull-place="missing" role="status">
      {'comment' in at ? 'That comment is' : 'Those lines are'} not on this page.{' '}
      <ExternalLink href={'comment' in at ? `${url}#${at.comment}` : `${url}/files`}>Open on GitHub</ExternalLink>
    </p>
  );
}

function Body({
  page,
  client,
  daemon,
  address,
  refresh,
  changes,
  tab,
  onTab,
  at,
  asked,
  onNavigate,
  chat,
  side,
  refreshing,
  foot,
}: {
  readonly foot?: HTMLElement | null | undefined;
  readonly chat?: DaemonFerretScope | undefined;
  readonly side?: { readonly onBack: () => void; readonly whole: string } | undefined;
  readonly refreshing: boolean;
  readonly tab: PullTab;
  /** A tab pressed: the page above holds the choice, because the width it chooses depends on it. */
  readonly onTab: (to: TabId) => void;
  readonly at: ThingPlace | undefined;
  readonly asked: number;
  readonly onNavigate: (to: string) => void;
  readonly page: PullPage;
  readonly client: PullsClient;
  readonly daemon: string;
  readonly address: PullAddress;
  readonly refresh: () => void;
  readonly changes: number;
}) {
  const goingTo = placeKey(at, asked);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const going = useGoTo(
    root,
    within => (at === undefined ? [] : findPlace(within, at)),
    goingTo,
    true,
    at !== undefined && 'path' in at ? 'moment' : 'marked',
  );
  const { pull } = page;
  const enqueueSend = useEnqueueSend(daemon);
  // The words of the header and of the CI tab are this pull request's: the app's own Quote button names it (the conversation and the files have their own, with the comment and the lines).
  const source = pullQuoteSource(daemon, address, address.number);
  const own = (part: ReactNode): ReactNode =>
    source === undefined ? part : <QuoteSource {...source}>{part}</QuoteSource>;
  // Beside a chat the merge bar (method, branches, the amber sentences) is behind a press on Merge: its rule is the same bar.
  const [mergeOpen, setMergeOpen] = useState(false);
  return (
    <ComposeDock
      address={address}
      author={pull.author.login}
      client={client}
      enqueueSend={enqueueSend}
      chat={chat}
      foot={foot}
      key={keptKey(daemon, address)}
      keepKey={keptKey(daemon, address)}
      headSha={pull.headSha}
      onChanged={refresh}
      pullUrl={pull.url}
    >
      {side === undefined ? (
        <>
          {own(<PullHeader pull={pull} />)}
          <ReviewButton open={pull.state === 'open'} />
          <MergeBar address={address} client={client} onChanged={refresh} pull={pull} />
        </>
      ) : (
        <>
          {own(
            <PullHeaderCompact
              actions={
                <>
                  {canOfferMerge(pull) && (
                    <button
                      aria-expanded={mergeOpen}
                      className="kt-btn kt-btn--sm"
                      data-merge-toggle=""
                      onClick={() => setMergeOpen(open => !open)}
                      type="button"
                    >
                      Merge
                    </button>
                  )}
                  <ReviewButton inline open={pull.state === 'open'} />
                </>
              }
              now={Date.now()}
              onBack={side.onBack}
              onRefresh={refresh}
              refreshing={refreshing}
              whole={side.whole}
              pull={pull}
            />,
          )}
          {mergeOpen && <MergeBar address={address} client={client} onChanged={refresh} pull={pull} />}
        </>
      )}
      <UnderlineTabs
        current={tab}
        label="Pull request"
        marker="data-pull-tab"
        onSelect={onTab}
        tabs={[
          { id: 'conversation', label: `Conversation (${page.comments.length + page.reviews.length})` },
          { id: 'files', label: `Files (${pull.changedFiles})` },
          { id: 'ci', label: 'CI' },
        ]}
      />
      {going === 'missing' && at !== undefined && <NotHere at={at} url={pull.url} />}
      <div className="contents" ref={setRoot}>
        {tab === 'conversation' && <Conversation at={at} page={page} />}
        {tab === 'files' && (
          <FilesTab address={address} at={at} client={client} daemon={daemon} pull={pull} refresh={changes} />
        )}
        {tab === 'ci' && (
          <div className="grid gap-panel">
            {own(<CiTab checks={page.checks} pull={pull} />)}
            <CiRunsTab
              client={client}
              daemon={daemon}
              onNavigate={onNavigate}
              scope={{ project: address.project, repo: { owner: address.owner, name: address.name } }}
              target={{ pr: address.number }}
            />
          </div>
        )}
      </div>
    </ComposeDock>
  );
}

/** One pull request: header, then Conversation · Files · CI. Strangers' text is drawn inert (see `SafeProse`). */
export function PullPageView({
  client,
  daemon,
  address,
  onNavigate,
  tab: openTab = 'conversation',
  at,
  asked = 0,
  side,
}: {
  /** Where on the page to stand: what the link that led here names. */
  readonly at?: ThingPlace | undefined;
  /** Moves when it is asked for again: the page goes there again. */
  readonly asked?: number;
  /**
   * Beside a ferret's chat: the same page, narrow, `Quote` goes into THAT chat's message box, and the way back goes to the
   * list the panel came from instead of the project page. `whole` is the address of the whole page.
   */
  readonly side?: { readonly chat: DaemonFerretScope; readonly onBack: () => void; readonly whole: string } | undefined;
  readonly tab?: PullTab;
  readonly client: PullsClient;
  readonly daemon: string;
  readonly address: PullAddress;
  readonly onNavigate: (to: string) => void;
}) {
  const { reading, refresh, changes } = useReading(client, address);
  const page = reading.status === 'ready' ? reading.page : reading.status === 'paused' ? reading.page : undefined;
  // Two halves of a diff take the room there is; everything else on this page is words, and keeps the width one reads.
  const { split } = useDiffView();
  // The tab is the one on the page NOW (the one it was opened with, until a person presses another): the width follows it.
  const [tab, setTab] = useState<TabId>(openTab);
  // Asked for again while it is open (another link to it was pressed): go to what THAT link names.
  const [came, setCame] = useState({ asked, openTab });
  if (came.asked !== asked || came.openTab !== openTab) {
    setCame({ asked, openTab });
    setTab(openTab);
  }
  const wide = tab === 'files' && split;
  // The foot of the sheet (beside a chat): the dock puts "In the message box" there, outside what scrolls.
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  const frame = (node: ReactNode) =>
    side === undefined ? (
      node
    ) : (
      <NarrowFrame>
        <div className="flex h-full min-h-0 flex-col">
          {node}
          <div
            className="shrink-0 border-t border-border-soft bg-bg px-xs empty:hidden"
            data-pull-foot=""
            ref={setFoot}
          />
        </div>
      </NarrowFrame>
    );
  const Page = side === undefined ? 'main' : 'section';
  const again = (
    <button className="kt-btn kt-btn--sm" disabled={reading.status === 'loading'} onClick={refresh} type="button">
      Refresh
    </button>
  );
  return frame(
    // A link in anybody's words here stands in THIS project, whatever chat the page is beside.
    <LinkPlaceProvider project={address.project}>
      <Page
        className={`min-h-0 overflow-y-auto ${side === undefined ? 'h-full p-panel pt-0' : 'flex-1 p-xs pt-0'}`}
        data-pull-page={`${address.owner}/${address.name}#${String(address.number)}`}
        data-pull-side={side === undefined ? undefined : ''}
      >
        {side === undefined && (
          <PageBar daemon={daemon} onNavigate={onNavigate} project={address.project} wide={wide}>
            {again}
          </PageBar>
        )}
        <div
          className={`mx-auto w-full min-w-0 ${side === undefined ? `grid ${pageWidth(wide)} content-start gap-panel` : page === undefined ? 'grid content-start gap-xs' : 'flex flex-col gap-xs'}${reading.status === 'loading' ? ' min-h-[calc(100%-3rem)] grid-rows-[auto_1fr]' : ''}`}
        >
          {side !== undefined && page === undefined && (
            <div className="grid gap-xs">
              <SideBar side={side} />
              {again}
            </div>
          )}
          {reading.status === 'loading' && <Loading kind="panel" label="Loading this pull request…" />}
          {reading.status === 'failed' && (
            <p className="kt-panel m-0 p-panel text-meta text-warn" data-pull-failed="" role="alert">
              Could not read this pull request: {reading.message}
            </p>
          )}
          {reading.status === 'paused' && <Pause until={reading.until} />}
          {reading.status === 'ready' && reading.stale !== undefined && (
            <p className="m-0 text-meta text-warn" data-pull-stale="" role="status">
              This is the last page read; refreshing failed: {reading.stale}
            </p>
          )}
          {page !== undefined && (
            <Body
              address={address}
              changes={changes}
              client={client}
              daemon={daemon}
              page={page}
              refresh={refresh}
              tab={tab}
              onTab={setTab}
              asked={asked}
              at={at}
              onNavigate={onNavigate}
              chat={side?.chat}
              refreshing={reading.status === 'loading'}
              side={side === undefined ? undefined : { onBack: side.onBack, whole: side.whole }}
              foot={foot}
            />
          )}
        </div>
      </Page>
    </LinkPlaceProvider>,
  );
}
