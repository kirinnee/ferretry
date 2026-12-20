/**
 * THE PROJECT PAGE'S PRs HOOKS, drawn over the one overview read the PRs screen uses:
 *  - `ProjectRuns` is the Runs tab: each open PR with CI as a row (repo, number, title, CI word) that opens that PR's CI.
 *  - `ProjectChecksSource` is the "needs you" strip's source: how many of the owner's PRs are red, and where a tap goes.
 */
import { useScreenHref } from '@ferretry/app';
import { Loading, RouteLink } from '@ferretry/app/ui';
import { useEffect } from 'react';
import { repoSegment } from '../../../contract/repo-segment.ts';
import { StatusIcon, STATUS_TEXT } from '../ci-run/ci-status.tsx';
import type { ListClient } from './api.ts';
import { CI_ROW_WORDS } from './model.ts';
import { CI_STATUS } from './pull-row.tsx';
import { pullsWithCi, redChecks } from './project-ci-model.ts';
import { projectPagePath } from '../../lib/paths.ts';
import { useOverview } from './use-overview.ts';

interface Props {
  readonly client: ListClient;
  readonly daemon: string;
  readonly project: string;
}

export function ProjectRuns({
  client,
  daemon,
  project,
  onNavigate,
}: Props & { readonly onNavigate: (to: string) => void }) {
  const { reading } = useOverview(client);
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
          Could not refresh ({reading.stale}). This is the last list that was read.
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

/** Draws nothing; says how many of the owner's PRs in this project have a red check, as the overview moves. */
export function ProjectChecksSource({
  client,
  daemon,
  project,
  report,
}: Props & { readonly report: (need: { readonly count: number; readonly to: string } | null) => void }) {
  const { reading } = useOverview(client);
  const hrefOf = useScreenHref();
  const view =
    reading.status === 'ready' ? reading.overview.projects.find(each => each.project === project) : undefined;
  const red = view === undefined ? [] : redChecks(view);
  const only = red.length === 1 ? red[0] : undefined;
  const list = `${projectPagePath(daemon, project)}?tab=runs`;
  const to =
    only === undefined
      ? list
      : (hrefOf(daemon, 'pulls', 'pull-ci', {
          project,
          repo: repoSegment(only.repo),
          number: String(only.pull.number),
        }) ?? list);
  const count = red.length;
  useEffect(() => {
    report(count === 0 ? null : { count, to });
  }, [report, count, to]);
  return null;
}
