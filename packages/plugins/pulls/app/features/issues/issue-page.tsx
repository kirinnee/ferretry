/**
 * One issue (Projects design, step 5): its title and labels, the description and the comments as GitHub text drawn inert
 * (`SafeProse`), read only, and "Make a task". Nothing here writes to GitHub: a comment is made on GitHub (the link is on
 * the page). The card is the board's: the issue becomes a card on this project's board, linked back to the issue.
 */
import { Badge, Button, ExternalLink, Loading, Spinner } from '@ferretry/app/ui';
import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { budgetSentence, type IssuePage } from '../../../contract/index.ts';
import { type PullsClient, reasonOf } from '../../lib/client.ts';
import { projectPagePath } from '../../lib/paths.ts';
import { Entry } from '../pr-page/conversation.tsx';
import { localTime } from '../pr-page/format.ts';
import { trimSpace } from '../pr-page/prose-model.ts';
import { SafeProse } from '../pr-page/safe-prose.tsx';
import { type IssueAddress, type IssuesClient, readIssuePage } from './api.ts';
import { CardChip } from './card-chip.tsx';
import { COMMENT_STEP, MAKING_WORDS, UNSURE_WORDS } from './model.ts';
import { useMakeCard } from './use-make-card.ts';

type Reading =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'paused'; readonly until: string }
  | { readonly status: 'ready'; readonly page: IssuePage; readonly stale?: string };

function useReading(client: IssuesClient, address: IssueAddress): { reading: Reading; refresh: () => void } {
  const [reading, setReading] = useState<Reading>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  const { project, owner, name, number } = address;
  useEffect(() => {
    let live = true;
    void tick;
    readIssuePage(client, { project, owner, name, number }).then(
      answer => {
        if (live)
          setReading(
            answer.kind === 'page' ? { status: 'ready', page: answer } : { status: 'paused', until: answer.until },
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
  return { reading, refresh: useCallback(() => setTick(value => value + 1), []) };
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
  readonly client: IssuesClient;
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
}: {
  readonly page: IssuePage;
  readonly client: IssuesClient;
  readonly daemon: string;
  readonly address: IssueAddress;
  readonly refresh: () => void;
  readonly onOpen: (to: string) => void;
}) {
  const { issue } = page;
  const [limit, setLimit] = useState(COMMENT_STEP);
  const shown = page.comments.slice(0, limit);
  const left = page.comments.length - shown.length;
  return (
    <>
      <header className="grid gap-xs border-b border-border-strong pb-panel" data-issue-header="">
        <p className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
          {issue.repo.owner}/{issue.repo.name}
        </p>
        <h1 className="m-0 break-words font-display text-display font-bold tracking-display">
          <bdi>{issue.title}</bdi> <span className="font-normal text-muted">#{issue.number}</span>
        </h1>
        <div className="flex flex-wrap items-center gap-xs">
          <Badge tone="ok">Open</Badge>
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
      <div className="grid gap-panel" data-issue-conversation="">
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
        <p className="m-0 text-meta text-muted">
          Read only. <ExternalLink href={issue.url}>Comment on GitHub</ExternalLink>.
          {page.truncated && ` Only the first ${page.comments.length} comments are shown here.`}
        </p>
      </div>
    </>
  );
}

export function IssuePageView({
  client,
  daemon,
  address,
  onNavigate,
}: {
  readonly client: PullsClient;
  readonly daemon: string;
  readonly address: IssueAddress;
  readonly onNavigate: (to: string) => void;
}) {
  const { reading, refresh } = useReading(client, address);
  return (
    <main
      className="h-full min-h-0 overflow-y-auto p-panel"
      data-issue-page={`${address.owner}/${address.name}#${String(address.number)}`}
    >
      <div className="mx-auto grid w-full max-w-4xl content-start gap-panel">
        <div className="flex items-center justify-between gap-md">
          <button
            className="inline-flex w-fit items-center gap-xs text-meta text-muted hover:text-fg"
            onClick={() => onNavigate(projectPagePath(daemon, address.project))}
            type="button"
          >
            <ArrowLeft aria-hidden="true" size={14} /> Back to project
          </button>
          <button className="kt-btn kt-btn--sm" disabled={reading.status === 'loading'} onClick={refresh} type="button">
            Refresh
          </button>
        </div>
        {reading.status === 'loading' && <Loading kind="bar" label="Loading this issue…" />}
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
          />
        )}
      </div>
    </main>
  );
}
