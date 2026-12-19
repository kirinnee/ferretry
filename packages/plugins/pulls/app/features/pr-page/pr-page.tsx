import { Loading, UnderlineTabs } from '@ferretry/app/ui';
import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { budgetSentence, PullsChanged, type PullPage } from '../../../contract/index.ts';
import { CiTab as CiRunsTab } from '../ci-run/ci-runs-list.tsx';
import { type PullAddress, type PullsClient, readPullPage, reasonOf } from '../../lib/client.ts';
import { changesThisPull } from '../../lib/live.ts';
import { projectPagePath } from '../../lib/paths.ts';
import { useEnqueueSend } from '../../lib/enqueue-send.ts';
import { ComposeDock, ReviewButton } from '../compose/index.ts';
import { CiTab } from './ci-tab.tsx';
import { Conversation } from './conversation.tsx';
import { FilesTab } from './files-tab.tsx';
import { localTime } from './format.ts';
import { PullHeader } from './header.tsx';
import { MergeBar } from '../merge/merge-bar.tsx';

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
  const [reading, setReading] = useState<Reading>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  const [changes, setChanges] = useState(0);
  const { project, owner, name, number } = address;
  useEffect(
    () =>
      client.subscribe?.(PullsChanged, payload => {
        if (!changesThisPull(payload, { project, owner, name, number })) return;
        setChanges(value => value + 1);
        setTick(value => value + 1);
      }),
    [client, project, owner, name, number],
  );
  useEffect(() => {
    let live = true;
    void tick;
    readPullPage(client, { project, owner, name, number }).then(
      answer => {
        if (!live) return;
        setReading(previous =>
          answer.kind === 'page'
            ? { status: 'ready', page: answer }
            : {
                status: 'paused',
                until: answer.until,
                ...('page' in previous && previous.page ? { page: previous.page } : {}),
              },
        );
      },
      (cause: unknown) => {
        if (!live) return;
        setReading(previous =>
          previous.status === 'ready'
            ? { status: 'ready', page: previous.page, stale: reasonOf(cause) }
            : { status: 'failed', message: reasonOf(cause) },
        );
      },
    );
    return () => {
      live = false;
    };
  }, [client, project, owner, name, number, tick]);
  return { reading, refresh: useCallback(() => setTick(value => value + 1), []), changes };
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
}: {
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
  return (
    <ComposeDock
      address={address}
      author={pull.author.login}
      client={client}
      enqueueSend={enqueueSend}
      headSha={pull.headSha}
      onChanged={refresh}
      pullUrl={pull.url}
    >
      <PullHeader pull={pull} />
      <ReviewButton open={pull.state === 'open'} />
      <MergeBar address={address} client={client} onChanged={refresh} pull={pull} />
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
}: {
  readonly tab?: PullTab;
  readonly client: PullsClient;
  readonly daemon: string;
  readonly address: PullAddress;
  readonly onNavigate: (to: string) => void;
}) {
  const { reading, refresh, changes } = useReading(client, address);
  const page = reading.status === 'ready' ? reading.page : reading.status === 'paused' ? reading.page : undefined;
  return (
    <main
      className="h-full min-h-0 overflow-y-auto p-panel"
      data-pull-page={`${address.owner}/${address.name}#${String(address.number)}`}
    >
      <div className="mx-auto grid w-full max-w-4xl content-start gap-panel">
        <div className="flex items-center justify-between gap-md">
          <button
            className="inline-flex w-fit items-center gap-xs text-meta text-muted hover:text-fg"
            type="button"
            onClick={() => onNavigate(projectPagePath(daemon, address.project))}
          >
            <ArrowLeft size={14} aria-hidden="true" /> Back to project
          </button>
          <button className="kt-btn kt-btn--sm" disabled={reading.status === 'loading'} onClick={refresh} type="button">
            Refresh
          </button>
        </div>
        {reading.status === 'loading' && <Loading kind="bar" label="Loading this pull request…" />}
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
          />
        )}
      </div>
    </main>
  );
}
