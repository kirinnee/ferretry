import { ApiError } from '@ferretry/kernel/contract';
import type { EndpointHandler } from '@ferretry/kernel/manifest';
import type { GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import { ProjectIdSchema, type ProjectsApi } from '@ferretry/plugin-projects/contract';
import { MAX_RELEASE_REPOS, PULLS_CODES, type PullEndpoints, type ReleaseEntry } from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { reposOf } from '../watch/repos.ts';
import { readReleases, type ReleaseScope } from './read.ts';

export interface ReleasesDeps {
  readonly github: Pick<GithubClient, 'get'>;
  readonly projects: Pick<ProjectsApi, 'find'>;
  readonly accounts: Pick<GitAccountsApi, 'list'>;
  readonly nowMs: () => number;
}

/**
 * `GET /v1/pulls/:project/releases`: for each GitHub repository of the project, its latest release and what is waiting on
 * the default branch since. Read when asked, never on a timer of its own: the reads are conditional, so a repeat of an
 * unchanged answer costs GitHub nothing, and the screen asking (every minute while open, and on the watch's own wake-up)
 * is what sets the pace. A repository with no account to read it as is `unread`, never "no releases".
 */
export const releasesHandler =
  (deps: ReleasesDeps): EndpointHandler<typeof PullEndpoints.releases> =>
  async ({ call, params }) => {
    const stray = call.request.query.keys().next();
    if (stray.done !== true) throw new ApiError(400, `unknown parameter ${stray.value}`, 'unknown_parameter');
    const id = ProjectIdSchema.safeParse(params.project);
    if (!id.success) throw new ApiError(400, 'the project id in the path is not usable', 'invalid_project_id');
    const project = await deps.projects.find(id.data);
    if (project === undefined) throw new ApiError(404, 'Ferretry has no project with that id', PULLS_CODES.notFound);
    const accounts = await deps.accounts.list();
    const all = reposOf(project, accounts);
    // More than the answer may hold are not read (each costs GitHub questions every minute the tab is open), and the answer says how many.
    const refs = all.slice(0, MAX_RELEASE_REPOS);
    const notListed = all.length - refs.length;
    const scopes: ReleaseScope[] = [];
    const slots: (ReleaseEntry | undefined)[] = [];
    for (const ref of refs) {
      if (ref.account === undefined) {
        slots.push({ state: 'unread', repo: ref.repo, code: PULLS_CODES.noAccount });
        continue;
      }
      slots.push(undefined);
      scopes.push({ project: project.id, account: ref.account.id, repo: ref.repo });
    }
    const read = [...(await readReleases(deps.github, scopes, deps.nowMs))];
    const repos = slots.map(slot => slot ?? (read.shift() as ReleaseEntry));
    return { project: project.id, repos, ...(notListed > 0 ? { notListed } : {}) };
  };
