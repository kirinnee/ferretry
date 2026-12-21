import type { GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { GithubClient } from './adapters/github/client.ts';
import { branchesRoutes } from './features/branches/index.ts';
import { type FerretPullDeps, ferretPullRoutes } from './features/ferret/index.ts';
import { ciRoutes, type JobLogCache } from './features/ci/index.ts';
import { threadsRoute } from './features/threads/routes.ts';
import { detailRoutes } from './features/detail/index.ts';
import type { watchFeature } from './features/watch/index.ts';
import { filesRoutes } from './features/files/index.ts';
import { type PostServices, postRoutes } from './features/post/index.ts';
import { type FerretChoiceServices, ferretChoicesRoute } from './features/ferrets/index.ts';
import { mergeRoutes } from './features/merge/index.ts';
import type { MergeGateReader } from './features/merge/order.ts';
import { rerunRoutes } from './features/rerun/index.ts';
import { releasesRoutes } from './features/releases/index.ts';
import { type IssuesDeps, issuesRoutes } from './features/issues/index.ts';
import type { PullsCache } from './lib/cache/store.ts';

/** What every later unit's routes and jobs are built from: the one GitHub client (one budget) and the one cache. */
export interface PullsServices {
  /** P12: a ferret's folder, to find its own branch's PR. */
  readonly ferret: Pick<FerretPullDeps, 'ferrets' | 'projects' | 'home'>;
  readonly github: GithubClient;
  readonly cache: PullsCache;
  /** The project a route names, and the accounts that still exist. */
  readonly projects: Pick<ProjectsApi, 'find'>;
  readonly accounts: Pick<GitAccountsApi, 'list' | 'jobLog' | 'mergePull' | 'enqueuePull'>;
  /** P4: finished jobs' logs, kept in memory. */
  readonly logs: JobLogCache;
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
    ...ciRoutes(services, services.logs), // E8: CI runs, jobs, steps and timing; P4: a job's log
    ...branchesRoutes(services), // G3 U5: the latest PR of each branch
    ...releasesRoutes(services), // P4: the latest release and what waits to be released
    ...ferretPullRoutes({ ...services, ...services.ferret }), // P12: a ferret's own PR and CI
    'GET /v1/pulls/:project/:repo/:number/threads': threadsRoute({ ...acting, nowIso }), // E6: review threads
    ...detailRoutes(services), // E4: the PR page
    ...watch.routes, // E2: the watch status and settings
    ...filesRoutes(services),
    ...postRoutes(acting), // E7 and P5
    'GET /v1/pulls/:project/:repo/:number/ferrets': ferretChoicesRoute(services), // P5: where a quote can go
    ...issuesRoutes({ ...acting, nowMs: services.nowMs, board: services.board, ferrets: services.ferrets }), // P6: issues
    ...mergeRoutes({ ...acting, nowIso, board: services.board }), // owner Q4: the person merges, or joins the merge queue
    ...rerunRoutes(acting), // a person re-runs a run's failed jobs
  };
};
