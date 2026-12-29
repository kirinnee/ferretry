import type { GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectId, ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { GithubClient } from './adapters/github/client.ts';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { branchesHandler } from './features/branches/index.ts';
import { type FerretPullDeps, ferretPullRoutes } from './features/ferret/index.ts';
import { ciHandlers, type JobLogCache } from './features/ci/index.ts';
import type { CiRouteDeps } from './features/ci/routes.ts';
import type { PullsApi } from '../contract/index.ts';
import { CiEndpoints, MergeEndpoints, PostEndpoints, PullEndpoints } from '../contract/index.ts';
import { threadsHandler } from './features/threads/routes.ts';
import { detailHandler } from './features/detail/index.ts';
import type { watchFeature } from './features/watch/index.ts';
import { contentHandler, filesHandler } from './features/files/index.ts';
import { type PostServices, postHandlers } from './features/post/index.ts';
import { type FerretChoiceServices, ferretChoicesHandler } from './features/ferrets/index.ts';
import { mergeHandlers } from './features/merge/index.ts';
import type { MergeGateReader } from './features/merge/order.ts';
import { rerunHandler } from './features/rerun/index.ts';
import { releasesHandler } from './features/releases/index.ts';
import { type IssuesDeps, issuesHandlers } from './features/issues/index.ts';
import type { PullsCache } from './lib/cache/store.ts';

/** What every later unit's routes and jobs are built from: the one GitHub client (one budget) and the one cache. */
export interface PullsServices {
  /** P12: a ferret's folder, to find its own branch's PR. */
  readonly ferret: Pick<FerretPullDeps, 'ferrets' | 'projects' | 'watched'>;
  readonly github: GithubClient;
  readonly cache: PullsCache;
  /** The project a route names, and the accounts that still exist. */
  readonly projects: Pick<ProjectsApi, 'find' | 'mergeConsent'>;
  readonly accounts: Pick<
    GitAccountsApi,
    'list' | 'jobLog' | 'picture' | 'mergePull' | 'enqueuePull' | 'mergeReviewed' | 'mergedByPerson' | 'mergedAtGithub'
  >;
  /** Every check of a commit, complete or `unknown`: what a merge card stands on. */
  readonly checksOn: PullsApi['checksOn'];
  /** P4: finished jobs' logs, kept in memory, and what masks one on its way out. */
  readonly logs: JobLogCache;
  readonly redaction: CiRouteDeps['redaction'];
  readonly nowMs: () => number;
  /** E7: what a post needs besides the client (Gate's audit door), and P10's poke. */
  readonly post: Pick<PostServices, 'record' | 'log' | 'poke'>;
  /** P5: the fleet, for choosing where a quote goes. */
  readonly ferrets: FerretChoiceServices['ferrets'];
  /** P6: Board, where a card made from an issue goes (absent: issues are read, no card is made); and its merge gate, for the repo order. */
  readonly board: () => (ReturnType<IssuesDeps['board']> & MergeGateReader) | undefined;
}

/** Each unit adds ONE line here, naming its routes. */
export const pullsRoutes = (services: PullsServices, watch: ReturnType<typeof watchFeature>) => {
  // What every acting route is built from: Gate's audit door, the one client, the project and the accounts.
  const acting = {
    ...services.post,
    github: services.github,
    projects: services.projects,
    accounts: services.accounts,
  };
  const nowIso = () => new Date(services.nowMs()).toISOString();
  return {
    // E8: CI runs, jobs, steps and timing; P4: a job's log; a person re-runs a run's failed jobs
    ...serveEndpoints(CiEndpoints, { ...ciHandlers(services, services.logs), rerun: rerunHandler(acting) }),
    ...serveEndpoints(PullEndpoints, {
      page: detailHandler(services), // E4: the PR page
      threads: threadsHandler({ ...acting, nowIso }), // E6: review threads
      files: filesHandler(services),
      content: contentHandler(services), // P13
      branches: branchesHandler(services), // G3 U5: the latest PR of each branch
      releases: releasesHandler(services), // P4: the latest release and what waits to be released
      ...issuesHandlers({ ...acting, nowMs: services.nowMs, board: services.board, ferrets: services.ferrets }), // P6
    }),
    ...ferretPullRoutes({ ...services, ...services.ferret }), // P12: a ferret's own PR and CI
    ...watch.routes, // E2: the watch status and settings
    // E7 and P5: posts; where a quote can go
    ...serveEndpoints(PostEndpoints, { ...postHandlers(acting), ferrets: ferretChoicesHandler(services) }),
    // owner Q4: the person merges, or joins the merge queue
    ...serveEndpoints(
      MergeEndpoints,
      mergeHandlers({
        ...acting,
        nowIso,
        board: services.board,
        card: {
          checksOn: services.checksOn,
          switchOf: async project => await services.projects.mergeConsent(project as ProjectId),
          reviewed: async (repo, number, headSha) =>
            await services.accounts.mergeReviewed({ repo: `${repo.owner}/${repo.name}`, number, headSha }),
        },
        mergedByPerson: async merged => await services.accounts.mergedByPerson(merged),
        mergedAtGithub: async merged => await services.accounts.mergedAtGithub(merged),
      }),
    ),
  };
};
