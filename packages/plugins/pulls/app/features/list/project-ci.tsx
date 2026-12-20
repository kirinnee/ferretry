/**
 * THE PROJECT PAGE'S RED-CHECKS SOURCE (the "needs you" strip), drawn over the kept overview reading the PRs tab shares:
 * how many of the owner's PRs are red, and where a tap goes. It reads PASSIVELY (the snapshot without marking the watch as
 * viewed), so opening a project never makes the watcher look at quiet repositories more often and costs no GitHub call.
 */
import { useScreenHref } from '@ferretry/app';
import { useEffect, useMemo } from 'react';
import { repoSegment } from '../../../contract/repo-segment.ts';
import type { ListClient } from './api.ts';
import { type ChecksReading, checksReading, redChecks } from './project-ci-model.ts';
import { projectPagePath } from '../../lib/paths.ts';
import { useStoredOverview } from './use-stored-overview.ts';

interface Props {
  readonly client: ListClient;
  readonly daemon: string;
  readonly project: string;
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
  // One red PR opens its CI; several open this project's red PRs: the daemon's PR list scoped to the project.
  const list = hrefOf(daemon, 'pulls', 'pulls');
  const scoped =
    list === undefined ? projectPagePath(daemon, project) : `${list}?project=${encodeURIComponent(project)}`;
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
