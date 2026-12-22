/**
 * Issues on a project's PR area (Projects design, step 5): per GitHub repository, the open issues, newest update first. Read
 * only. A row opens the issue's page in the app; an issue that already has a board card says so ("Task &F12") instead of
 * offering one again. Each repository is one panel: its name and how long ago it was checked (grey after 5 minutes).
 *
 * Everything a stranger wrote (a title, a label, a login) is data: text, isolated for bidi (`<bdi>`), breaking anywhere so one
 * unbroken name can never widen the page. A GitHub link is shown only for an `https://github.com` address.
 */
import { useScreenHref } from '@ferretry/app';
import { Badge, ExternalLink, RouteLink } from '@ferretry/app/ui';
import { ExternalLink as ExternalIcon, MessageSquare } from 'lucide-react';
import { useState } from 'react';
import type { IssueRepoEntry, IssueSummary } from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import { folded } from '../list/model.ts';
import { localTime } from '../pr-page/format.ts';
import { safeGithubUrl } from '../threads/place.ts';
import type { PullsClient } from '../../lib/client.ts';
import { CardChip } from './card-chip.tsx';
import {
  ageLabel,
  checkedLabel,
  CODE_WORDS,
  ISSUES_MORE,
  ISSUES_SHOWN,
  isOld,
  MORE_ON_GITHUB,
  NO_ISSUES,
  notListedWords,
} from './model.ts';
import { landOnIssues } from '../list/list-url.ts';
import { useIssues } from './use-issues.ts';

interface Shared {
  readonly daemon: string;
  readonly project: string;
  readonly nowMs: number;
  readonly onOpen: (to: string) => void;
}

const nameOf = (repo: IssueSummary['repo']): string => `${repo.owner}/${repo.name}`;

function IssueRow({ issue, shared }: { readonly issue: IssueSummary; readonly shared: Shared }) {
  const hrefOf = useScreenHref();
  const to = hrefOf(shared.daemon, 'pulls', 'issue', {
    project: shared.project,
    repo: repoSegment(issue.repo),
    number: String(issue.number),
  });
  const github = safeGithubUrl(issue.url);
  const body = (
    <span className="min-w-0 flex-1">
      <span className="block min-w-0 text-ui font-medium text-fg [overflow-wrap:anywhere]">
        <bdi>{issue.title}</bdi> <span className="font-normal text-muted">#{issue.number}</span>
      </span>
      <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-xs gap-y-1 text-meta text-muted">
        <span className="[overflow-wrap:anywhere]">
          <bdi>{issue.author.login}</bdi>
        </span>
        {issue.labels.map(label => (
          <Badge data-issue-label={label.name} key={label.name} tone="pend">
            {label.name}
          </Badge>
        ))}
        {issue.comments > 0 && (
          <span className="inline-flex items-center gap-1" data-issue-comments={issue.comments}>
            <MessageSquare aria-hidden="true" size={12} />
            <span className="sr-only">Comments: </span>
            {issue.comments}
          </span>
        )}
        <time dateTime={issue.updatedAt} title={localTime(issue.updatedAt)}>
          updated {ageLabel(shared.nowMs, issue.updatedAt)}
        </time>
        {issue.card !== undefined && <CardChip daemon={shared.daemon} id={issue.card} />}
      </span>
    </span>
  );
  const row = 'flex min-h-control min-w-0 flex-1 items-start gap-sm px-control-x py-row-y text-left no-underline';
  return (
    <li className="flex min-w-0 items-stretch" data-issue-row={issue.number}>
      {to === undefined ? (
        <div className={row}>{body}</div>
      ) : (
        <RouteLink className={`${row} hover:bg-hover-fill`} onNavigate={shared.onOpen} to={to}>
          {body}
        </RouteLink>
      )}
      {github !== undefined && (
        <ExternalLink className="flex shrink-0 items-center px-control-x text-muted hover:text-fg" href={github}>
          <ExternalIcon aria-hidden="true" size={16} />
          <span className="sr-only">Open issue #{issue.number} on GitHub</span>
        </ExternalLink>
      )}
    </li>
  );
}

function RepoIssues({ entry, shared }: { readonly entry: IssueRepoEntry; readonly shared: Shared }) {
  const [limit, setLimit] = useState(ISSUES_SHOWN);
  const issues = entry.state === 'read' ? entry.issues : [];
  const { shown, more } = folded(issues, limit);
  const old = entry.state === 'read' && isOld(shared.nowMs, entry.checkedAt);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)] gap-xs" data-issues-repo={entry.repo.name}>
      <h4 className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-xs text-ui font-semibold text-fg">
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <bdi>{nameOf(entry.repo)}</bdi>
        </span>
        {entry.state === 'read' && (
          <>
            <span className="text-meta font-normal text-muted">
              {entry.issues.length}
              {entry.more ? '+' : ''} open
            </span>
            <time
              className={`text-meta font-normal ${old ? 'text-faint' : 'text-muted'}`}
              data-issues-checked={old ? 'old' : 'fresh'}
              dateTime={entry.checkedAt}
              title={localTime(entry.checkedAt)}
            >
              {checkedLabel(shared.nowMs, entry.checkedAt)}
            </time>
          </>
        )}
      </h4>
      {entry.state === 'unread' && (
        <p className="m-0 text-meta text-warn" data-issues-unread={entry.code} role="status">
          {CODE_WORDS[entry.code]}
        </p>
      )}
      {entry.state === 'read' && entry.issues.length === 0 && <p className="m-0 text-meta text-muted">{NO_ISSUES}</p>}
      {shown.length > 0 && (
        <ul className="kt-panel m-0 list-none divide-y divide-border-soft p-0">
          {shown.map(issue => (
            <IssueRow issue={issue} key={issue.number} shared={shared} />
          ))}
        </ul>
      )}
      {more > 0 && (
        <button
          className="kt-btn kt-btn--sm w-fit"
          data-issues-more=""
          onClick={() => setLimit(value => value + ISSUES_MORE)}
          type="button"
        >
          {more > ISSUES_MORE ? `Show ${ISSUES_MORE} more (${more} hidden)` : `Show ${more} more`}
        </button>
      )}
      {entry.state === 'read' && entry.more && more === 0 && (
        <p className="m-0 text-meta text-muted">{MORE_ON_GITHUB}</p>
      )}
    </li>
  );
}

export interface IssuesSectionProps extends Shared {
  readonly client: PullsClient;
}

export function IssuesSection({ client, ...shared }: IssuesSectionProps) {
  const reading = useIssues(client, shared.project);
  // Nothing to say while it loads or when the project holds no GitHub repository: the section is simply not there.
  if (reading.status === 'loading') return null;
  if (reading.status === 'failed')
    return (
      <p className="m-0 text-meta text-warn" data-issues-failed="" role="status">
        Could not read issues: {reading.message}
      </p>
    );
  if (reading.answer.repos.length === 0) return null;
  return (
    <section
      aria-label="Issues"
      className="grid grid-cols-[minmax(0,1fr)] gap-xs"
      data-issues={shared.project}
      ref={landOnIssues}
    >
      <h3 className="m-0 text-ui font-semibold text-fg">Issues</h3>
      {reading.stale !== undefined && (
        <p className="m-0 text-meta text-warn" role="status">
          Could not refresh ({reading.stale}). This is what was read before.
        </p>
      )}
      <ul className="m-0 grid grid-cols-[minmax(0,1fr)] list-none gap-sm p-0">
        {reading.answer.repos.map(entry => (
          <RepoIssues entry={entry} key={nameOf(entry.repo)} shared={shared} />
        ))}
      </ul>
      {reading.answer.notListed !== undefined && (
        <p className="m-0 text-meta text-muted" data-issues-not-listed="">
          {notListedWords(reading.answer.notListed)}
        </p>
      )}
    </section>
  );
}
