/**
 * THE PROJECT PAGE'S PRs HOOKS, drawn over the one kept overview reading of a daemon (`overview-store.ts`):
 *  - `ProjectRuns` is the Runs tab: each open PR with CI as a row (repo, number, title, CI word) that opens that PR's CI.
 *  - `ProjectChecksSource` is the "needs you" strip's source: how many of the owner's PRs are red, and where a tap goes.
 *    It reads PASSIVELY (the snapshot without marking the watch as viewed), so opening a project never makes the watcher look
 *    at quiet repositories more often and costs no GitHub call.
 */
import { useScreenHref } from '@ferretry/app';
import { Loading, RouteLink } from '@ferretry/app/ui';
import { useEffect, useMemo } from 'react';
import { repoSegment } from '../../../contract/repo-segment.ts';
import { StatusIcon, STATUS_TEXT } from '../ci-run/ci-status.tsx';
import type { PullsClient } from '../../lib/client.ts';
import { CI_ROW_WORDS } from './model.ts';
import { CI_STATUS } from './pull-row.tsx';
import { type ChecksReading, checksReading, pullsWithCi } from './project-ci-model.ts';
import { projectPagePath } from '../../lib/paths.ts';
import { needsOf, openTotal } from '../overview/overview-model.ts';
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
}: Props & { readonly onNavigate: (to: string) => void }) {
  // A tab the person opened keeps its last good rows across tab changes, reads only while it is open and visible, and is an
  // active screen: it reads the one kept overview, and keeps the watch at its faster pace like the PR screens.
  const { reading } = useStoredOverview(client, 'active');
  const hrefOf = useScreenHref();
  if (reading.status === 'loading') return <Loading kind="bar" label="Reading this project’s CI runs…" />;
  if (reading.status === 'failed')
    return (
      <p className="m-0 text-meta text-warn" role="status">
        Could not read CI runs: {reading.message}
      </p>
    );
  const view = reading.overview.projects.find(each => each.project === project);
  const rows = view === undefined ? [] : pullsWithCi(view);
  return (
    <section aria-label="Runs" className="kt-panel grid gap-sm p-panel">
      <h2 className="m-0 text-title font-semibold text-fg">CI runs</h2>
      {reading.stale !== undefined && (
        <p className="m-0 text-meta text-warn" role="status">
          Couldn’t refresh ({reading.stale}). This is the last list that was read.
        </p>
      )}
      {rows.length === 0 ? (
        <p className="m-0 text-meta text-muted" data-runs-empty="">
          No open pull request has CI right now.
        </p>
      ) : (
        <ul className="m-0 grid list-none gap-xs p-0" data-project-runs="">
          {rows.map(({ repo, pull }) => {
            const status = CI_STATUS[pull.ci];
            const to = hrefOf(daemon, 'pulls', 'pull-ci', {
              project,
              repo: repoSegment(repo),
              number: String(pull.number),
            });
            const key = `${repo.owner}/${repo.name}#${pull.number}`;
            const body = (
              <>
                <span className="min-w-0 text-ui font-medium text-fg [overflow-wrap:anywhere]">
                  <bdi>{pull.title}</bdi>{' '}
                  <span className="font-normal text-muted">
                    {repo.name}#{pull.number}
                  </span>
                </span>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 text-meta font-medium ${status === undefined ? 'text-faint' : STATUS_TEXT[status]}`}
                  data-run-ci={pull.ci}
                >
                  {status !== undefined && <StatusIcon status={status} />}
                  {CI_ROW_WORDS[pull.ci]}
                </span>
              </>
            );
            const row =
              'flex min-h-[44px] min-w-0 flex-1 flex-col items-start gap-xs rounded-panel border border-border-strong bg-surface-2 px-panel py-2 text-left no-underline sm:flex-row sm:items-center sm:justify-between';
            return (
              <li className="flex min-w-0" data-run-row={key} key={key}>
                {to === undefined ? (
                  <div className={row}>{body}</div>
                ) : (
                  <RouteLink className={row} onNavigate={onNavigate} to={to}>
                    {body}
                  </RouteLink>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * Draws nothing; says which of four it is (ready, failed, hidden, loading) and NAMES what needs the person in this project: a repository
 * whose CI of main fails ("checkout: CI fails on main") and a PR that waits for the person's Yes ("#118 needs your Yes to merge"). Only what a
 * press really solves or shows; a red PR check is not in it. Facts and words are `repoFacts`' and `waitsForYes`.
 */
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
  const items = useMemo(
    () =>
      view === undefined
        ? []
        : needsOf(view.repos, {
            ci: `${projectPagePath(daemon, project)}?tab=ci`,
            pull: (repo, number) =>
              hrefOf(daemon, 'pulls', 'pull', { project, repo: repoSegment(repo), number: String(number) }) ??
              `${projectPagePath(daemon, project)}?tab=prs`,
          }),
    [view, daemon, project, hrefOf],
  );
  const to = `${projectPagePath(daemon, project)}?tab=prs`;
  const told = useMemo(() => checksReading(reading, { count: items.length, to, items }), [reading, items, to]);
  useEffect(() => {
    report(told);
  }, [report, told]);
  return null;
}

/** The number at PRs in the tab row: this project's open PRs as the watch holds them, passively (no GitHub call, no pace change). */
export function ProjectPrCountSource({
  client,
  daemon,
  project,
  report,
}: Props & { readonly report: (reading: ChecksReading) => void }) {
  const { reading } = useStoredOverview(client, 'passive');
  const view =
    reading.status === 'ready' ? reading.overview.projects.find(each => each.project === project) : undefined;
  const total = view === undefined ? { count: 0, more: false } : openTotal(view.repos);
  const { count, more } = total;
  const to = `${projectPagePath(daemon, project)}?tab=prs`;
  const told = useMemo(() => checksReading(reading, { count, to, more }), [reading, count, more, to]);
  useEffect(() => {
    report(told);
  }, [report, told]);
  return null;
}
