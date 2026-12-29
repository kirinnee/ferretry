/**
 * The PRs section on a project's own page (r9 E3, the first implementation of Projects' insights hook): this project's
 * watch switch and open PRs, the same block the PRs screen draws, so the two can never disagree.
 */
import { useOptionalRouter } from '@ferretry/app';
import { Loading, useNow } from '@ferretry/app/ui';
import type { PullsClient } from '../../lib/client.ts';
import { parseRepoSegment } from '../../../contract/repo-segment.ts';
import { FILTER_WORDS, FILTERS } from './model.ts';
import { currentAddress, readScope, withScope } from './list-url.ts';
import { ProjectBlock } from './project-block.tsx';
import { useStoredOverview } from './use-stored-overview.ts';

export interface ProjectPullsProps {
  readonly client: PullsClient;
  readonly daemon: string;
  readonly project: string;
  readonly onNavigate: (to: string) => void;
  readonly nowMs?: number;
  /** `passive`: the list is drawn but not on show (a hidden panel): the watch is not told a screen is open. */
  readonly reading?: 'active' | 'passive';
}

export function ProjectPulls({
  client,
  daemon,
  project,
  onNavigate,
  nowMs,
  reading: mode = 'active',
}: ProjectPullsProps) {
  // The page's PRs tab: the one kept overview of this daemon (its last good rows survive a tab change), an active screen.
  const { reading, refresh } = useStoredOverview(client, mode);
  const now = useNow(nowMs);
  // The filter is the address's `?filter=` (the red count's link arrives with `failing`), read afresh on every draw.
  useOptionalRouter();
  const { pathname, search } = currentAddress();
  const { filter = 'all', repo } = readScope(search);
  if (reading.status === 'loading') return <Loading kind="bar" label="Reading this project’s pull requests…" />;
  if (reading.status === 'failed')
    return (
      <p className="m-0 text-meta text-warn" role="status">
        Could not read pull requests: {reading.message}
      </p>
    );
  const view = reading.overview.projects.find(each => each.project === project);
  if (view === undefined)
    return (
      <p className="m-0 text-meta text-muted" data-pulls-empty="unknown-project">
        This daemon does not list this project yet.
      </p>
    );
  // A press on a repository in the Overview narrows the list to that repository (`?repo=owner~name`); a name no repository here has narrows nothing.
  const only = repo === undefined ? undefined : parseRepoSegment(repo);
  const narrowed =
    only === undefined
      ? undefined
      : view.repos.filter(each => each.repo.owner === only.owner && each.repo.name === only.name);
  const shownView = narrowed === undefined || narrowed.length === 0 ? view : { ...view, repos: narrowed };
  return (
    <div className="grid gap-sm">
      {narrowed !== undefined && narrowed.length > 0 && only !== undefined && (
        <p
          className="m-0 flex min-w-0 items-center gap-xs text-meta text-muted"
          data-pulls-only-repo={`${only.owner}/${only.name}`}
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">
            Only {only.owner}/{only.name}
          </span>
          <button
            className="kt-tab !px-xs min-h-[44px]"
            onClick={() => onNavigate(withScope(pathname, search, { repo: undefined }))}
            type="button"
          >
            All repositories
          </button>
        </p>
      )}
      <div aria-label="Show" className="flex min-w-0 flex-wrap gap-xs" role="toolbar">
        {FILTERS.map(key => (
          <button
            aria-pressed={key === filter}
            className="kt-tab !px-xs min-w-0"
            data-pulls-filter={key}
            key={key}
            onClick={() => onNavigate(withScope(pathname, search, { filter: key }))}
            type="button"
          >
            {FILTER_WORDS[key]}
          </button>
        ))}
      </div>
      {reading.stale !== undefined && (
        <p className="m-0 text-meta text-warn" role="status">
          Couldn’t refresh ({reading.stale}). This is the last list that was read.
        </p>
      )}
      <ProjectBlock
        client={client}
        daemon={daemon}
        filter={filter}
        noRepo={reading.projects.get(project)?.noRepo === true}
        nowMs={now}
        onChanged={refresh}
        onOpen={onNavigate}
        view={shownView}
      />
    </div>
  );
}
