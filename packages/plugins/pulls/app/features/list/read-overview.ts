/** What the PRs screen and the project strip read in one go: the watch, and the project names beside it. */
import type { ReadPress } from '@ferretry/app/ui';
import { z } from 'zod';
import { type PullsClient, pullsApi } from '../../lib/client.ts';
import { type LocalRepo, localRepoOf } from './local-repos.ts';

/** Projects' own list, read by route key like every half that needs a project's name (it is not a dependency). */
const PROJECTS_ROUTE = 'GET /v1/projects';

/**
 * The page's own read is quiet; a Try again's `press` (`quiet: false`) is the person's, and may open the passkey prompt.
 * `passive` asks for the same snapshot WITHOUT telling the watch a screen is open (the default read does, and keeps the
 * watch at its faster pace): a surface that only wants a count, like a project page's strip, reads this way.
 */
export const readOverview = (
  client: PullsClient,
  signal?: AbortSignal,
  press: ReadPress = {},
  passive = false,
  /** The project this screen shows: its repositories are looked at first. */
  project?: string,
) =>
  pullsApi(client).overview({
    quiet: true,
    ...(passive || project !== undefined
      ? { query: { ...(passive ? { passive: '1' } : {}), ...(project === undefined ? {} : { project }) } }
      : {}),
    ...(signal ? { signal } : {}),
    ...press,
  });

/** What the screen reads of a project: its id, its name and, when the record has one, the repositories last found in it. */
const ProjectFactsSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().min(1),
  path: z.string().optional(),
  repos: z.array(z.looseObject({ path: z.string(), remote: z.string().optional() })).optional(),
});

export interface ProjectFacts {
  readonly name: string;
  /** The project record says its folder holds no repository (a scan found none). Absent or unscanned is not "none". */
  readonly noRepo: boolean;
  /** The repositories the record names, with no GitHub read behind them. */
  readonly local: readonly LocalRepo[];
}

/** Project facts by id. A failure is an empty map: a project then shows by its short id, and the PRs still draw. */
export async function readProjects(
  client: PullsClient,
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, ProjectFacts>> {
  try {
    const list = z
      .array(ProjectFactsSchema)
      .parse(await client.call(PROJECTS_ROUTE, { quiet: true, ...(signal ? { signal } : {}) }));
    return new Map(
      list.map(project => [
        project.id,
        {
          name: project.name,
          noRepo: project.repos?.length === 0,
          local: (project.repos ?? []).map(repo => localRepoOf(repo, project.name)),
        },
      ]),
    );
  } catch {
    return new Map();
  }
}
