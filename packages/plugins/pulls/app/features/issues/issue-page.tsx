/**
 * One issue (Projects design, step 5): its title and labels, the description and the comments as GitHub text drawn inert
 * (`SafeProse`), a comment as the connected account (the pull request page's own box, by a press), and "Make a task". The card is
 * the board's: the issue becomes a card on this project's board, linked back to the issue.
 */
import { Badge, Button, ExternalLink, Loading, Spinner } from '@ferretry/app/ui';
import { LinkPlaceProvider, useRead } from '@ferretry/app';
import { useCallback, useState } from 'react';
import { budgetSentence, type IssuePage, type IssueState } from '../../../contract/index.ts';
import { type PullAddress, type PullsClient, pullParams, pullsApi, reasonOf } from '../../lib/client.ts';
import { useGoTo } from '../../lib/go-to.ts';
import type { ThingPlace } from '../../lib/thing.ts';
import { ComposeDock, OpenComment } from '../compose/index.ts';
import { keptKey } from '../compose/kept-words.ts';
import { Entry } from '../pr-page/conversation.tsx';
import { localTime } from '../pr-page/format.ts';
import { trimSpace } from '../pr-page/prose-model.ts';
import { commentName, findPlace, placeKey } from '../pr-page/place.ts';
import { SafeProse } from '../pr-page/safe-prose.tsx';
import { PageBar, SideBar, SideFrame, type SideWay } from '../pr-page/way-back.tsx';
import { CardChip } from './card-chip.tsx';
import { COMMENT_STEP, MAKING_WORDS, UNSURE_WORDS } from './model.ts';
import { useMakeCard } from './use-make-card.ts';

type Reading =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'paused'; readonly until: string }
  | { readonly status: 'ready'; readonly page: IssuePage; readonly stale?: string };

const STATE_WORDS: Readonly<Record<IssueState, string>> = {
  open: 'Open',
  closed: 'Closed',
  'not-planned': 'Closed as not planned',
  duplicate: 'Closed as a duplicate',
};

/** What names one issue: the project, the repository and the number. */
type IssueAddress = PullAddress;

function useReading(client: PullsClient, address: IssueAddress): { reading: Reading; refresh: () => void } {
  const api = pullsApi(client);
  const { project, owner, name, number } = address;
  const { value, error, refresh } = useRead(
    call => api.issue({ params: pullParams({ project, owner, name, number }), ...call }),
    [api, project, owner, name, number],
  );
  const reading: Reading =
    value !== undefined
      ? value.kind === 'page'
        ? { status: 'ready', page: value, ...(error === undefined ? {} : { stale: reasonOf(error) }) }
        : { status: 'paused', until: value.until }
      : error === undefined
        ? { status: 'loading' }
        : { status: 'failed', message: reasonOf(error) };
  return { reading, refresh: useCallback(() => void refresh(), [refresh]) };
}

/** The one action: put this issue on the project's board, or say it is there already. */
function CardBar({
  client,
  address,
  daemon,
  page,
  onMade,
  onOpen,
}: {
  readonly client: PullsClient;
  readonly address: IssueAddress;
  readonly daemon: string;
  readonly page: IssuePage;
  readonly onMade: () => void;
  readonly onOpen: (to: string) => void;
}) {
  const { phase, make } = useMakeCard(client, address, { onMade });
  const id = phase.status === 'made' ? phase.card.id : page.issue.card;
  return (
    <section aria-label="Task" className="kt-panel flex flex-wrap items-center gap-sm p-panel" data-issue-card-bar="">
      {id !== undefined ? (
        <>
          <CardChip daemon={daemon} id={id} onOpen={onOpen} />
          <span className="text-meta text-muted">
            {phase.status === 'made' && phase.card.holder !== undefined
              ? `Held by ${phase.card.holder}.`
              : 'This issue is on the board.'}
          </span>
        </>
      ) : (
        <>
          <Button
            aria-busy={phase.status === 'sending'}
            data-issue-make-card=""
            disabled={phase.status === 'sending'}
            onClick={() => void make()}
            type="button"
            variant="primary"
          >
            {phase.status === 'sending' ? (
              <>
                <Spinner size={14} wait /> {MAKING_WORDS}
              </>
            ) : (
              'Make a task'
            )}
          </Button>
          <span className="min-w-0 flex-1 text-meta text-muted">
            Puts this issue on the project’s board, linked back here.
          </span>
        </>
      )}
      {phase.status === 'unsure' && (
        <p className="m-0 basis-full text-meta text-warn" data-issue-card-unsure="" role="status">
          {UNSURE_WORDS}
        </p>
      )}
      {phase.status === 'failed' && (
        <p className="m-0 basis-full text-meta text-warn" data-issue-card-failed="" role="alert">
          {phase.message}
        </p>
      )}
    </section>
  );
}

function Body({
  page,
  client,
  daemon,
  address,
  refresh,
  onOpen,
  at,
  asked,
  compact,
}: {
  readonly at: ThingPlace | undefined;
  readonly asked: number;
  /** Beside a chat: a title of a line or two, not of a page. */
  readonly compact: boolean;
  readonly page: IssuePage;
  readonly client: PullsClient;
  readonly daemon: string;
  readonly address: IssueAddress;
  readonly refresh: () => void;
  readonly onOpen: (to: string) => void;
}) {
  const { issue } = page;
  const [limit, setLimit] = useState(COMMENT_STEP);
  // The comment a link led to is drawn, however far down it is.
  const wanted = at !== undefined && 'comment' in at ? at.comment : undefined;
  const place = wanted === undefined ? -1 : page.comments.findIndex(each => commentName(each.url) === wanted);
  const shown = page.comments.slice(0, Math.max(limit, place + 1));
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const going = useGoTo(root, within => (at === undefined ? [] : findPlace(within, at)), placeKey(at, asked));
  const left = page.comments.length - shown.length;
  return (
    <ComposeDock
      address={address}
      client={client}
      headSha=""
      keepKey={keptKey(daemon, address)}
      key={keptKey(daemon, address)}
      on="issue"
      onChanged={refresh}
      pullUrl={issue.url}
    >
      <header className="grid gap-xs border-b border-border-strong pb-panel" data-issue-header="">
        <p className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
          {issue.repo.owner}/{issue.repo.name}
        </p>
        <h1
          className={`m-0 break-words ${compact ? 'text-ui font-semibold leading-snug' : 'font-display text-display font-bold tracking-display'}`}
        >
          <bdi>{issue.title}</bdi> <span className="font-normal text-muted">#{issue.number}</span>
        </h1>
        <div className="flex flex-wrap items-center gap-xs">
          {issue.state !== undefined && (
            <Badge data-issue-state={issue.state} tone={issue.state === 'open' ? 'ok' : 'pend'}>
              {STATE_WORDS[issue.state]}
            </Badge>
          )}
          {issue.labels.map(label => (
            <Badge data-issue-label={label.name} key={label.name} tone="pend">
              {label.name}
            </Badge>
          ))}
        </div>
        <p className="m-0 text-meta text-muted">
          <strong className="font-medium text-fg">
            <bdi>{issue.author.login}</bdi>
          </strong>{' '}
          opened this {localTime(issue.createdAt)} · updated {localTime(issue.updatedAt)}
        </p>
        {issue.assignees.length > 0 && (
          <p className="m-0 text-meta text-muted" data-issue-assignees="">
            Assigned to{' '}
            {issue.assignees.map((login, at) => (
              <span key={login}>
                {at > 0 && ', '}
                <strong className="font-medium text-fg">
                  <bdi>{login}</bdi>
                </strong>
              </span>
            ))}
          </p>
        )}
      </header>
      <CardBar address={address} client={client} daemon={daemon} onMade={refresh} onOpen={onOpen} page={page} />
      {going === 'missing' && (
        <p className="m-0 text-meta text-warn" data-pull-place="missing" role="status">
          That comment is not on this page.{' '}
          <ExternalLink href={`${issue.url}#${wanted ?? ''}`}>Open on GitHub</ExternalLink>
        </p>
      )}
      <div className="grid gap-panel" data-issue-conversation="" ref={setRoot}>
        <Entry login={issue.author.login} url={issue.url} verb="opened this" when={issue.createdAt}>
          {trimSpace(issue.body) === '' ? (
            <p className="m-0 text-meta text-faint">No description provided.</p>
          ) : (
            <SafeProse sourceUrl={issue.url} text={issue.body} />
          )}
        </Entry>
        {shown.map(comment => (
          <Entry
            key={comment.id}
            login={comment.author.login}
            url={comment.url}
            verb="commented"
            when={comment.createdAt}
          >
            <SafeProse sourceUrl={comment.url} text={comment.body} />
          </Entry>
        ))}
        {left > 0 && (
          <p className="m-0" data-issue-more="">
            <Button onClick={() => setLimit(value => value + COMMENT_STEP)} size="sm" type="button">
              Show {Math.min(left, COMMENT_STEP)} more ({left} not shown yet)
            </Button>
          </p>
        )}
        {page.truncated && (
          <p className="m-0 text-meta text-muted" data-issue-cut="">
            Only the first {page.comments.length} comments are shown here.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-sm">
          <OpenComment />
          <span className="text-meta">
            <ExternalLink href={issue.url}>Open on GitHub</ExternalLink>
          </span>
        </div>
      </div>
    </ComposeDock>
  );
}

export function IssuePageView({
  client,
  daemon,
  address,
  onNavigate,
  at,
  asked = 0,
  side,
}: {
  /** Where on the page to stand: what the link that led here names. */
  readonly at?: ThingPlace | undefined;
  /** Moves when it is asked for again: the page goes there again. */
  readonly asked?: number;
  /** Beside a ferret's chat: the same page, narrow. */
  readonly side?: SideWay | undefined;
  readonly client: PullsClient;
  readonly daemon: string;
  readonly address: IssueAddress;
  readonly onNavigate: (to: string) => void;
}) {
  const { reading, refresh } = useReading(client, address);
  const again = (
    <button className="kt-btn kt-btn--sm" disabled={reading.status === 'loading'} onClick={refresh} type="button">
      Refresh
    </button>
  );
  const name = `${address.owner}/${address.name}#${String(address.number)}`;
  const parts = (
    <>
      {reading.status === 'loading' && <Loading kind="panel" label="Loading this issue…" />}
      {reading.status === 'failed' && (
        <p className="kt-panel m-0 p-panel text-meta text-warn" data-issue-failed="" role="alert">
          Could not read this issue: {reading.message}
        </p>
      )}
      {reading.status === 'paused' && (
        <p className="kt-panel m-0 p-panel text-meta text-warn" data-issue-paused="" role="status">
          {budgetSentence(localTime(reading.until))}. Nothing is read until then; Refresh tries again.
        </p>
      )}
      {reading.status === 'ready' && reading.stale !== undefined && (
        <p className="m-0 text-meta text-warn" data-issue-stale="" role="status">
          This is the last page read; refreshing failed: {reading.stale}
        </p>
      )}
      {reading.status === 'ready' && (
        <Body
          address={address}
          client={client}
          daemon={daemon}
          onOpen={onNavigate}
          page={reading.page}
          refresh={refresh}
          asked={asked}
          at={at}
          compact={side !== undefined}
        />
      )}
    </>
  );
  // A link in anybody's words here stands in THIS project, whatever chat the page is beside.
  return (
    <LinkPlaceProvider project={address.project}>
      {side === undefined ? (
        <main className="h-full min-h-0 overflow-y-auto p-panel pt-0" data-issue-page={name}>
          <PageBar daemon={daemon} onNavigate={onNavigate} project={address.project}>
            {again}
          </PageBar>
          <div
            className={`mx-auto grid w-full max-w-4xl content-start gap-panel${reading.status === 'loading' ? ' min-h-[calc(100%-3rem)] grid-rows-[auto_1fr]' : ''}`}
          >
            {parts}
          </div>
        </main>
      ) : (
        <SideFrame bar={<SideBar side={side}>{again}</SideBar>}>
          <section className="grid min-w-0 content-start gap-sm" data-issue-page={name}>
            {parts}
          </section>
        </SideFrame>
      )}
    </LinkPlaceProvider>
  );
}
