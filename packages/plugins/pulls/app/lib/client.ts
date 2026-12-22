import { type EndpointsClient, endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { PullsEndpoints } from '../../contract/index.ts';
import { repoSegment } from '../../contract/repo-segment.ts';

/**
 * The generated per-daemon client, narrowed to what a PRs & CI screen uses: calls (the guard is the client's own) and, where
 * the shell gives it, the daemon's events (a page reads again when its PR changed).
 */
export type PullsClient = Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>;

const calls = new WeakMap<object, EndpointsClient<typeof PullsEndpoints>>();

/** Every route of this plugin as a function (`api.page({ params })`), each answer checked against its row. One per client. */
export function pullsApi(client: PullsClient): EndpointsClient<typeof PullsEndpoints> {
  let api = calls.get(client);
  if (api === undefined) {
    api = endpointsClient(PullsEndpoints, client);
    calls.set(client, api);
  }
  return api;
}

/** The sentence a thrown thing says; a refusal is shown as the daemon worded it, never paraphrased. */
export const reasonOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

export interface PullAddress {
  readonly project: string;
  readonly owner: string;
  readonly name: string;
  readonly number: number;
}

/** The path of a route that names one pull request (or issue): `:project/:repo/:number`. */
export const pullParams = (address: PullAddress) => ({
  project: address.project,
  repo: repoSegment(address),
  number: String(address.number),
});

/** A project's repository, as every route names it. */
export interface RepoScope {
  readonly project: string;
  readonly repo: { readonly owner: string; readonly name: string };
}

/** The path of a route that names a repository: `:project/:repo`. */
export const repoParams = (scope: RepoScope) => ({ project: scope.project, repo: repoSegment(scope.repo) });
