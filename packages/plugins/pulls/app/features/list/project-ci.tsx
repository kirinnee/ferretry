/**
 * THE PROJECT PAGE'S PRs HOOKS, drawn over the one kept overview reading of a daemon (`overview-store.ts`):
 *  - `ProjectRuns` is the CI tab: main of every repository on top, then every commit's runs (one row per commit and branch,
 *    its worst state), newest first; a press opens the worst run's CI page.
 *  - `ProjectChecksSource` is the "needs you" strip's source: how many of the owner's PRs are red, and where a tap goes.
 *    It reads PASSIVELY (the snapshot without marking the watch as viewed), so opening a project never makes the watcher look
 *    at quiet repositories more often and costs no GitHub call.
 */
import { useScreenHref } from '@ferretry/app';
import { Loading, RouteLink, useNow } from '@ferretry/app/ui';
import { useEffect, useMemo } from 'react';
import { CI_NOT_READ, CI_WORDS, NO_COMMITS_WORD, type CiState, type RepoRef } from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import { StatusIcon, STATUS_TEXT } from '../ci-run/ci-status.tsx';
import type { PullsClient } from '../../lib/client.ts';
import { agoLabel } from './model.ts';
import { currentAddress } from './list-url.ts';
import { localTime } from '../pr-page/format.ts';
import { CI_STATUS } from './pull-row.tsx';
import {
  type CiCommitRow,
  type CiMainCard,
  type ChecksReading,
  checksReading,
  ciTab,
  readCiScope,
  redChecks,
  repoName,
  withCiScope,
} from './project-ci-model.ts';
import { projectPagePath } from '../../lib/paths.ts';
import { useStoredOverview } from './use-stored-overview.ts';

interface Props {
  readonly client: PullsClient;
  readonly daemon: string;
  readonly project: string;
}

export function ProjectRuns({
  client,
  daemon,
  project,
  onNavigate,
  nowMs,
}: Props & { readonly onNavigate: (to: string) => void; readonly nowMs?: number }) {
  // A tab the person opened keeps its last good rows across tab changes, reads only while it is open and visible, and is an
  // active screen: it reads the one kept overview, and keeps the watch at its faster pace like the PR screens.
  const { reading } = useStoredOverview(client, 'active');
  const hrefOf = useScreenHref();
  const now = useNow(nowMs);
  if (reading.status === 'loading') return <Loading kind="bar" label="Reading this project’s CI…" />;
  if (reading.status === 'failed')
    return (
      <p className="m-0 text-meta text-warn" role="status">
        Could not read CI: {reading.message}
      </p>
    );
  const view = reading.overview.projects.find(each => each.project === project);
  const { pathname, search } = currentAddress();
  const scope = readCiScope(search);
  const tab = view === undefined ? undefined : ciTab(view, scope);
  const runHref = (repo: RepoRef, runId: number): string | undefined =>
    hrefOf(daemon, 'pulls', 'ci-run', { project, repo: repoSegment(repo), runId: String(runId) });
  return (
    <section aria-label="CI" className="kt-panel grid gap-sm p-panel">
      <h2 className="m-0 text-title font-semibold text-fg">CI</h2>
      {reading.stale !== undefined && (
        <p className="m-0 text-meta text-warn" role="status">
          Couldn’t refresh ({reading.stale}). This is the last list that was read.
        </p>
      )}
      {tab === undefined || tab.mains.length === 0 ? (
        <p className="m-0 text-meta text-muted" data-runs-empty="">
          No repository is watched here yet.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-sm" data-ci-filters="">
            <FilterSelect
              label="Repository"
              value={scope.repo}
              options={tab.repos}
              onPick={repo => onNavigate(withCiScope(pathname, search, { repo, branch: undefined }))}
            />
            <FilterSelect
              label="Branch"
              value={scope.branch}
              options={tab.branches}
              onPick={branch => onNavigate(withCiScope(pathname, search, { branch }))}
            />
          </div>
          <ul className="m-0 grid list-none gap-xs p-0" data-ci-mains="">
            {tab.mains.map(card => (
              <MainCard card={card} key={repoName(card.repo)} now={now} />
            ))}
          </ul>
          {tab.rows.length === 0 ? (
            <p className="m-0 text-meta text-muted" data-runs-empty="">
              No run to show.
            </p>
          ) : (
            <ul className="m-0 grid list-none gap-xs p-0" data-project-runs="">
              {tab.rows.map(row => (
                <CommitRow
                  href={runHref(row.repo, row.open.id)}
                  key={row.key}
                  now={now}
                  onNavigate={onNavigate}
                  row={row}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

const ROW =
  'flex min-h-[44px] min-w-0 flex-1 flex-col items-start gap-xs rounded-panel border border-border-strong bg-surface-2 px-panel py-2 text-left no-underline sm:flex-row sm:items-center sm:justify-between';

function CiWord({
  ci,
  word,
  minutes,
}: {
  readonly ci: CiState;
  readonly word: string;
  readonly minutes?: number | undefined;
}) {
  const status = CI_STATUS[ci];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 text-meta font-medium ${status === undefined ? 'text-faint' : STATUS_TEXT[status]}`}
      data-run-ci={ci}
    >
      {status !== undefined && <StatusIcon status={status} />}
      {word}
      {minutes === undefined ? '' : ` ${minutes} min`}
    </span>
  );
}

/** One repository: its newest commit on main and the one word for main's CI. Not read says since when; the old facts stay. */
function MainCard({ card, now }: { readonly card: CiMainCard; readonly now: number }) {
  const { facts, repo } = card;
  const unread = facts.unread;
  return (
    <li className={ROW} data-ci-main={repoName(repo)}>
      <span className="min-w-0 text-ui font-medium text-fg [overflow-wrap:anywhere]">
        {repoName(repo)} <span className="font-normal text-muted">{facts.branch ?? ''}</span>
        {facts.commit !== undefined && (
          <span className="block font-normal text-muted">
            <bdi>{facts.commit.line}</bdi>
            {facts.commit.by === undefined ? '' : ` · ${facts.commit.by}`} · {agoLabel(now, facts.commit.at)}
          </span>
        )}
        {facts.mainState === 'empty' && <span className="block font-normal text-muted">{NO_COMMITS_WORD}</span>}
      </span>
      {unread !== undefined ? (
        <span className="shrink-0 text-meta font-medium text-warn" data-ci-unread="">
          Not read since {localTime(unread.since)}
        </span>
      ) : facts.ci.code === 'not-read' ? (
        <span className="shrink-0 text-meta text-faint">{CI_NOT_READ}</span>
      ) : (
        <CiWord ci={facts.ci.code} word={facts.ci.word} />
      )}
    </li>
  );
}

/** One commit of one branch: its workflows as a single row, worst state first; a press opens the worst run. */
function CommitRow({
  row,
  href,
  now,
  onNavigate,
}: {
  readonly row: CiCommitRow;
  readonly href: string | undefined;
  readonly now: number;
  readonly onNavigate: (to: string) => void;
}) {
  const body = (
    <>
      <span className="min-w-0 text-ui font-medium text-fg [overflow-wrap:anywhere]">
        <bdi>{row.title}</bdi>{' '}
        <span className="font-normal text-muted">
          {row.repo.name} · {row.branch}
          {row.sha === undefined ? '' : ` · ${row.sha.slice(0, 7)}`} · {row.workflows.length}{' '}
          {row.workflows.length === 1 ? 'workflow' : 'workflows'} · {agoLabel(now, row.updatedAt)}
        </span>
      </span>
      <CiWord ci={row.ci} minutes={row.minutes} word={CI_WORDS[row.ci].row} />
    </>
  );
  return (
    <li className="flex min-w-0" data-run-row={row.key} data-on-main={row.onMain ? '' : undefined}>
      {href === undefined ? (
        <div className={ROW}>{body}</div>
      ) : (
        <RouteLink className={ROW} onNavigate={onNavigate} to={href}>
          {body}
        </RouteLink>
      )}
    </li>
  );
}

function FilterSelect({
  label,
  value,
  options,
  onPick,
}: {
  readonly label: string;
  readonly value: string | undefined;
  readonly options: readonly string[];
  readonly onPick: (value: string | undefined) => void;
}) {
  return (
    <label className="grid gap-xs text-meta text-muted">
      {label}
      <select
        className="min-h-[44px] rounded-panel border border-border-strong bg-surface-2 px-2 text-ui text-fg"
        onChange={event => onPick(event.target.value === '' ? undefined : event.target.value)}
        value={value ?? ''}
      >
        <option value="">All</option>
        {options.map(each => (
          <option key={each} value={each}>
            {each}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Draws nothing; says which of four it is (ready, failed, hidden, loading) and how many PRs of this project are red. */
export function ProjectChecksSource({
  client,
  daemon,
  project,
  report,
}: Props & { readonly report: (reading: ChecksReading) => void }) {
  const { reading } = useStoredOverview(client, 'passive');
  const hrefOf = useScreenHref();
  const view =
    reading.status === 'ready' ? reading.overview.projects.find(each => each.project === project) : undefined;
  const red = view === undefined ? [] : redChecks(view);
  const only = red.length === 1 ? red[0] : undefined;
  // One red PR opens its CI; several open this page's PRs tab on its Failing filter (the same rule as the count), so the list
  // they open holds exactly the red PRs however many newer healthy ones sit above them.
  const scoped = `${projectPagePath(daemon, project)}?tab=prs&filter=failing`;
  const to =
    only === undefined
      ? scoped
      : (hrefOf(daemon, 'pulls', 'pull-ci', {
          project,
          repo: repoSegment(only.repo),
          number: String(only.pull.number),
        }) ?? scoped);
  const count = red.length;
  const told = useMemo(() => checksReading(reading, { count, to }), [reading, count, to]);
  useEffect(() => {
    report(told);
  }, [report, told]);
  return null;
}
