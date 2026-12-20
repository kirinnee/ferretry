/**
 * THE PROJECT PAGE'S RED-CHECKS SOURCE (the "needs you" strip), drawn over the one overview read the PRs screen uses: how
 * many of the owner's PRs are red, and where a tap goes.
 */
import { useScreenHref } from '@ferretry/app';
import { useEffect } from 'react';
import { repoSegment } from '../../../contract/repo-segment.ts';
import type { ListClient } from './api.ts';
import { redChecks } from './project-ci-model.ts';
import { projectPagePath } from '../../lib/paths.ts';
import { useOverview } from './use-overview.ts';

interface Props {
  readonly client: ListClient;
  readonly daemon: string;
  readonly project: string;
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
  const list = projectPagePath(daemon, project);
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
