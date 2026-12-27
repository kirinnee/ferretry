import type { DaemonFerretScope } from '@ferretry/app';
import { Loading, RouteLink, UnderlineTabs } from '@ferretry/app/ui';
import { ArrowLeft } from 'lucide-react';
import { useRead } from '@ferretry/app';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { budgetSentence, PullsChanged, type PullPage } from '../../../contract/index.ts';
import { CiTab as CiRunsTab } from '../ci-run/ci-runs-list.tsx';
import { type PullAddress, type PullsClient, pullParams, pullsApi, reasonOf } from '../../lib/client.ts';
import { changesThisPull } from '../../lib/live.ts';
import { projectPagePath } from '../../lib/paths.ts';
import { useEnqueueSend } from '../../lib/enqueue-send.ts';
import { ComposeDock, ReviewButton } from '../compose/index.ts';
import { keptKey } from '../compose/kept-words.ts';
import { CiTab } from './ci-tab.tsx';
import { Conversation } from './conversation.tsx';
import { NarrowFrame } from '../diff/use-wide.ts';
import { FilesTab } from './files-tab.tsx';
import { localTime } from './format.ts';
import { PullHeader, PullHeaderCompact } from './header.tsx';
import { MergeBar } from '../merge/merge-bar.tsx';
import { canOfferMerge } from '../merge/merge-model.ts';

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

function Body({
  page,
  client,
  daemon,
  address,
  refresh,
  changes,
  tab: openTab,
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
  readonly page: PullPage;
  readonly client: PullsClient;
  readonly daemon: string;
  readonly address: PullAddress;
  readonly refresh: () => void;
  readonly changes: number;
}) {
  const [tab, setTab] = useState<TabId>(openTab);
  const { pull } = page;
  const enqueueSend = useEnqueueSend(daemon);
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
      keepKey={keptKey(daemon, address, chat === undefined ? 'page' : 'side')}
      headSha={pull.headSha}
      onChanged={refresh}
      pullUrl={pull.url}
    >
      {side === undefined ? (
        <>
          <PullHeader pull={pull} />
          <ReviewButton open={pull.state === 'open'} />
          <MergeBar address={address} client={client} onChanged={refresh} pull={pull} />
        </>
      ) : (
        <>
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
          />
          {mergeOpen && <MergeBar address={address} client={client} onChanged={refresh} pull={pull} />}
        </>
      )}
      <UnderlineTabs
        current={tab}
        label="Pull request"
        marker="data-pull-tab"
        onSelect={setTab}
        tabs={[
          { id: 'conversation', label: `Conversation (${page.comments.length + page.reviews.length})` },
          { id: 'files', label: `Files (${pull.changedFiles})` },
          { id: 'ci', label: 'CI' },
        ]}
      />
      {tab === 'conversation' && <Conversation page={page} />}
      {tab === 'files' && <FilesTab address={address} client={client} daemon={daemon} pull={pull} refresh={changes} />}
      {tab === 'ci' && (
        <div className="grid gap-panel">
          <CiTab checks={page.checks} pull={pull} />
          <CiRunsTab
            client={client}
            daemon={daemon}
            scope={{ project: address.project, repo: { owner: address.owner, name: address.name } }}
            target={{ pr: address.number }}
          />
        </div>
      )}
    </ComposeDock>
  );
}

/** One pull request: header, then Conversation · Files · CI. Strangers' text is drawn inert (see `SafeProse`). */
export function PullPageView({
  client,
  daemon,
  address,
  onNavigate,
  tab = 'conversation',
  side,
}: {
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
  return frame(
    <Page
      className={`min-h-0 overflow-y-auto ${side === undefined ? 'h-full p-panel' : 'flex-1 p-xs'}`}
      data-pull-page={`${address.owner}/${address.name}#${String(address.number)}`}
      data-pull-side={side === undefined ? undefined : ''}
    >
      <div
        className={`mx-auto grid w-full min-w-0 ${side === undefined ? 'max-w-4xl' : ''} content-start ${side === undefined ? 'gap-panel' : 'gap-xs'}${reading.status === 'loading' ? ' min-h-full grid-rows-[auto_1fr]' : ''}`}
      >
        {(side === undefined || page === undefined) && (
          <div className="flex items-center justify-between gap-md">
            <button
              className="inline-flex w-fit items-center gap-xs text-meta text-muted hover:text-fg"
              type="button"
              data-pull-back={side === undefined ? 'project' : 'list'}
              onClick={() =>
                side === undefined ? onNavigate(projectPagePath(daemon, address.project)) : side.onBack()
              }
            >
              <ArrowLeft size={14} aria-hidden="true" /> {side === undefined ? 'Back to project' : 'Pull requests'}
            </button>
            {side !== undefined && (
              <RouteLink className="text-meta text-muted hover:text-fg" data-pull-whole="" to={side.whole}>
                Open the whole page
              </RouteLink>
            )}
            <button
              className="kt-btn kt-btn--sm"
              disabled={reading.status === 'loading'}
              onClick={refresh}
              type="button"
            >
              Refresh
            </button>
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
            chat={side?.chat}
            refreshing={reading.status === 'loading'}
            side={side === undefined ? undefined : { onBack: side.onBack, whole: side.whole }}
            foot={foot}
          />
        )}
      </div>
    </Page>,
  );
}
