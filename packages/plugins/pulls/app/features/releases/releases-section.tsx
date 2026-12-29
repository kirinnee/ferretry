/**
 * Releases on a project's PR area (Projects design, step 5): per GitHub repository, the latest release and what is waiting
 * to be released. Read-only. Each repository is one panel: its name and how long ago it was checked (grey after 5 minutes),
 * then the release (tag, title, age, a link to GitHub) and the answer to "is anything waiting?" with the merged PRs listed.
 *
 * Everything a stranger wrote (a release title, a PR title) is data: text, isolated for bidi (`<bdi>`), breaking anywhere
 * so one unbroken name can never widen the page. A GitHub link is shown only for an `https://github.com` address.
 */
import { useScreenHref } from '@ferretry/app';
import { ExternalLink, RouteLink } from '@ferretry/app/ui';
import { ExternalLink as ExternalIcon } from 'lucide-react';
import { useState } from 'react';
import type { ReadyToRelease, ReleaseEntry, RepoRef } from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import { folded } from '../list/model.ts';
import { localTime } from '../pr-page/format.ts';
import { safeGithubUrl } from '../threads/place.ts';
import type { PullsClient } from '../../lib/client.ts';
import {
  CAPPED_WORDS,
  checkedLabel,
  CODE_WORDS,
  isOld,
  NO_RELEASES,
  notListedWords,
  publishedLabel,
  READY_SHOWN,
  waitingWords,
} from './model.ts';
import { useReleases } from './use-releases.ts';

interface Shared {
  readonly daemon: string;
  readonly project: string;
  readonly nowMs: number;
  readonly onOpen: (to: string) => void;
}

const nameOf = (repo: RepoRef): string => `${repo.owner}/${repo.name}`;

function Waiting({
  ready,
  repo,
  shared,
}: {
  readonly ready: ReadyToRelease;
  readonly repo: RepoRef;
  readonly shared: Shared;
}) {
  const hrefOf = useScreenHref();
  const [limit, setLimit] = useState(READY_SHOWN);
  const { shown, more } = folded(ready.pulls, limit);
  return (
    <div className="grid gap-xs" data-release-ready={ready.commits}>
      <p className={`m-0 text-ui ${ready.commits === 0 ? 'text-muted' : 'font-medium text-fg'}`}>
        {waitingWords(ready)}
      </p>
      {shown.length > 0 && (
        <ul className="m-0 grid list-none gap-1 p-0 text-meta">
          {shown.map(pull => {
            const to = hrefOf(shared.daemon, 'pulls', 'pull', {
              project: shared.project,
              repo: repoSegment(repo),
              number: String(pull.number),
            });
            const body = (
              <>
                <span className="mono shrink-0 text-muted">#{pull.number}</span>
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <bdi>{pull.title}</bdi>
                </span>
              </>
            );
            return (
              <li data-release-pull={pull.number} key={pull.number}>
                {to === undefined ? (
                  <span className="flex min-w-0 gap-xs">{body}</span>
                ) : (
                  <RouteLink
                    className="flex min-w-0 gap-xs text-fg no-underline hover:underline"
                    onNavigate={shared.onOpen}
                    to={to}
                  >
                    {body}
                  </RouteLink>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {more > 0 && (
        <button
          className="kt-btn kt-btn--sm w-fit"
          data-release-more=""
          onClick={() => setLimit(value => value + 20)}
          type="button"
        >
          {more > 20 ? `Show 20 more (${more} hidden)` : `Show ${more} more`}
        </button>
      )}
      {ready.morePulls > 0 && (
        <p className="m-0 text-meta text-muted">and {ready.morePulls} more merged pull requests</p>
      )}
      {ready.capped && <p className="m-0 text-meta text-muted">{CAPPED_WORDS}</p>}
    </div>
  );
}

function Release({
  entry,
  shared,
}: {
  readonly entry: Extract<ReleaseEntry, { state: 'read' }>;
  readonly shared: Shared;
}) {
  const { latest } = entry;
  if (latest === undefined) return <p className="m-0 text-ui text-muted">{NO_RELEASES}</p>;
  const github = safeGithubUrl(latest.url);
  return (
    <div className="flex min-w-0 items-start gap-xs" data-release-latest={latest.tag}>
      <p className="m-0 min-w-0 flex-1 text-ui text-fg [overflow-wrap:anywhere]">
        <bdi className="mono font-medium">{latest.tag}</bdi>
        {latest.name !== undefined && latest.name !== latest.tag && (
          <>
            {' '}
            <bdi>{latest.name}</bdi>
          </>
        )}{' '}
        <time className="text-meta text-muted" dateTime={latest.publishedAt} title={localTime(latest.publishedAt)}>
          · released {publishedLabel(shared.nowMs, latest.publishedAt)}
        </time>
      </p>
      {github !== undefined && (
        <ExternalLink className="flex shrink-0 items-center text-muted hover:text-fg" href={github}>
          <ExternalIcon aria-hidden="true" size={16} />
          <span className="sr-only">Open release {latest.tag} on GitHub</span>
        </ExternalLink>
      )}
    </div>
  );
}

function RepoReleases({ entry, shared }: { readonly entry: ReleaseEntry; readonly shared: Shared }) {
  const when =
    entry.state === 'read' ? (
      <time
        className={`text-meta font-normal ${isOld(shared.nowMs, entry.checkedAt) ? 'text-faint' : 'text-muted'}`}
        data-release-checked={isOld(shared.nowMs, entry.checkedAt) ? 'old' : 'fresh'}
        dateTime={entry.checkedAt}
        title={localTime(entry.checkedAt)}
      >
        {checkedLabel(shared.nowMs, entry.checkedAt)}
      </time>
    ) : null;
  return (
    <li className="kt-panel grid gap-xs p-panel" data-release-repo={entry.repo.name}>
      <h4 className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-xs text-ui font-semibold text-fg">
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <bdi>{nameOf(entry.repo)}</bdi>
        </span>
        {when}
      </h4>
      {entry.state === 'unread' ? (
        <p className="m-0 text-meta text-warn" data-release-unread={entry.code} role="status">
          {CODE_WORDS[entry.code]}
        </p>
      ) : (
        <>
          <Release entry={entry} shared={shared} />
          {entry.ready !== undefined && <Waiting ready={entry.ready} repo={entry.repo} shared={shared} />}
          {entry.readyCode !== undefined && (
            <p className="m-0 text-meta text-warn" data-release-unread={entry.readyCode} role="status">
              What is waiting could not be counted. {CODE_WORDS[entry.readyCode]}
            </p>
          )}
        </>
      )}
    </li>
  );
}

export interface ReleasesSectionProps extends Shared {
  readonly client: PullsClient;
}

export function ReleasesSection({ client, ...shared }: ReleasesSectionProps) {
  const reading = useReleases(client, shared.project);
  // Nothing to say while it loads or when the project holds no GitHub repository: the section is simply not there.
  if (reading.status === 'loading') return null;
  if (reading.status === 'failed')
    return (
      <p className="m-0 text-meta text-warn" data-releases-failed="" role="status">
        Could not read releases: {reading.message}
      </p>
    );
  if (reading.answer.repos.length === 0) return null;
  return (
    <section aria-label="Releases" className="grid gap-xs" data-releases={shared.project}>
      <h3 className="m-0 text-ui font-semibold text-fg">Releases</h3>
      {reading.stale !== undefined && (
        <p className="m-0 text-meta text-warn" role="status">
          Could not refresh ({reading.stale}). This is what was read before.
        </p>
      )}
      <ul className="m-0 grid list-none gap-sm p-0">
        {reading.answer.repos.map(entry => (
          <RepoReleases entry={entry} key={nameOf(entry.repo)} shared={shared} />
        ))}
      </ul>
      {reading.answer.notListed !== undefined && (
        <p className="m-0 text-meta text-muted" data-releases-not-listed="">
          {notListedWords(reading.answer.notListed)}
        </p>
      )}
    </section>
  );
}
