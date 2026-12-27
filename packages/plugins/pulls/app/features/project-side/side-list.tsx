/**
 * THE PROJECT PANEL BESIDE A CHAT, the list: what needs the person (only when something does), the repositories as rows, the open PRs. The
 * parts are the Overview's own, narrow: no second look. A PR press opens the PR in place (the caller maps the link); every other press goes
 * where its address says. It reads the one kept overview, and tells the watch a screen is open only while the panel is on show.
 */
import { useScreenHref } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import { AlertCircle, ChevronRight } from 'lucide-react';
import { useMemo } from 'react';
import type { WatchProjectView } from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import type { PullsClient } from '../../lib/client.ts';
import { projectPagePath } from '../../lib/paths.ts';
import { EMPTY_WORDS, emptyReason } from '../list/model.ts';
import { useStoredOverview } from '../list/use-stored-overview.ts';
import { needsOf } from '../overview/overview-model.ts';
import { OverviewOpenPulls, OverviewRepositories } from '../overview/overview-parts.tsx';

/** How many things the panel names before the rest is one press away. */
const NEEDS_SHOWN = 4;

function PanelNeeds({
  daemon,
  project,
  view,
  onNavigate,
}: {
  readonly daemon: string;
  readonly project: string;
  readonly view: WatchProjectView | undefined;
  readonly onNavigate: (to: string) => void;
}) {
  const hrefOf = useScreenHref();
  const rows = useMemo(
    () =>
      view === undefined
        ? []
        : needsOf(view.repos, {
            ci: `${projectPagePath(daemon, project)}?tab=ci`,
            pull: (repo, number) =>
              hrefOf(daemon, 'pulls', 'pull', { project, repo: repoSegment(repo), number: String(number) }),
          }),
    [view, daemon, project, hrefOf],
  );
  if (rows.length === 0) return null;
  const more = rows.length - NEEDS_SHOWN;
  return (
    <nav
      aria-label="Needs you"
      className="grid min-w-0 rounded-panel border border-warn px-panel py-xs"
      data-project-side-needs=""
    >
      {rows.slice(0, NEEDS_SHOWN).map(row => (
        <RouteLink
          className="flex min-h-[44px] min-w-0 items-center gap-xs text-ui text-fg no-underline"
          data-project-side-need={row.id}
          key={row.id}
          onNavigate={onNavigate}
          to={row.to}
        >
          <AlertCircle
            aria-hidden="true"
            className={`shrink-0 ${row.id.startsWith('main-') ? 'text-err' : 'text-warn'}`}
            size={16}
          />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{row.words}</span>
          <ChevronRight aria-hidden="true" className="shrink-0 text-muted" size={16} />
        </RouteLink>
      ))}
      {more > 0 && (
        <RouteLink
          className="flex min-h-[44px] items-center text-meta text-muted underline"
          data-project-side-needs-more=""
          onNavigate={onNavigate}
          to={`${projectPagePath(daemon, project)}?tab=overview`}
        >
          {more} more
        </RouteLink>
      )}
    </nav>
  );
}

export function ProjectSideList({
  client,
  daemon,
  project,
  shown,
  onNavigate,
}: {
  readonly client: PullsClient;
  readonly daemon: string;
  readonly project: string;
  readonly shown: boolean;
  readonly onNavigate: (to: string) => void;
}) {
  const part = { client, daemon, project, layout: 'narrow', onNavigate } as const;
  // The panel on show is a screen the watch should know about; a hidden one reads what is kept.
  const { reading } = useStoredOverview(client, shown ? 'active' : 'passive', project);
  const view =
    reading.status === 'ready' ? reading.overview.projects.find(each => each.project === project) : undefined;
  // With no repository in the answer the two parts would say only "No open PRs": the reason is the true sentence (no account, watch off, not read yet).
  // Only the project's own record can tell "no repository in the folder" from "not read yet": the reading carries it.
  const noRepo = reading.status === 'ready' && reading.projects.get(project)?.noRepo === true;
  const reason = view !== undefined && view.repos.length === 0 ? emptyReason(view, [], 'all', noRepo) : undefined;
  // A project's own repositories stand in the panel with no GitHub read behind them: they are listed, and the sentence is the part's own.
  const hasLocal = reading.status === 'ready' && (reading.projects.get(project)?.local.length ?? 0) > 0;
  if (reason !== undefined && !hasLocal)
    return (
      <p className="m-panel text-meta text-muted" data-project-side-empty={reason} role="status">
        {EMPTY_WORDS[reason]}
      </p>
    );
  if (reason !== undefined) return <OverviewRepositories {...part} />;
  // The same air between the parts as on the project page (22 px), so a heading never sticks to the card above it.
  return (
    <div className="grid min-w-0 gap-[22px]" data-project-side-parts="">
      <PanelNeeds daemon={daemon} onNavigate={onNavigate} project={project} view={view} />
      <OverviewRepositories {...part} />
      <OverviewOpenPulls {...part} />
    </div>
  );
}
