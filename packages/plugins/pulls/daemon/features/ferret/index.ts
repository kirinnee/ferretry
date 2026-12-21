import { ferretOf } from '@ferretry/core-gate/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { ApiError, decodeParameter, jsonResponse, queryValues, type RouteHandler } from '@ferretry/kernel/contract';
import type { FerretsApi, LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import {
  FERRET_PULL_ROUTE,
  FERRET_PULL_WORDS,
  FerretPullSchema,
  isUsableBranch,
  PR_FLOW_INSTRUCTION,
  PR_FLOW_PART_ID,
} from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { readFerretPull } from './read.ts';
import { commonDirectoryFor, scopeOfFolder } from './scope.ts';

export interface FerretPullDeps {
  readonly github: Pick<GithubClient, 'get' | 'getAll'>;
  readonly projects: Pick<ProjectsApi, 'list' | 'ownershipOfFolder'>;
  readonly accounts: Pick<GitAccountsApi, 'list'>;
  /** Ferrets, when it is there: a ferret's own work folder and the managed worktrees. */
  readonly ferrets: () => Pick<FerretsApi, 'workFolder' | 'workBranch' | 'managedWorktrees'> | undefined;
  readonly nowMs: () => number;
  /** The owner's home folder: a project there or above is the home project, whose scan ranks last (the ownership table). */
  readonly home?: () => Promise<string>;
}

const unavailable = (why: keyof typeof FERRET_PULL_WORDS) =>
  jsonResponse(FerretPullSchema.parse({ outcome: 'unavailable', why, message: FERRET_PULL_WORDS[why] }));

/** `GET /v1/pulls/for-ferret/:ferret`: the ferret's branch PR and CI. A ferret may ask only about itself. */
export const ferretPullRoutes = (deps: FerretPullDeps): Readonly<Record<typeof FERRET_PULL_ROUTE, RouteHandler>> => ({
  [FERRET_PULL_ROUTE]: async call => {
    for (const name of call.request.query.keys())
      if (name !== 'branch') throw new ApiError(400, `unknown parameter ${name}`, 'unknown_parameter');
    const ferret = decodeParameter(call.params.get('ferret') ?? '') ?? '';
    if (ferret === '' || ferret.length > 128) throw new ApiError(400, 'the ferret id is not usable', 'invalid_request');
    const caller = ferretOf(call);
    if (caller !== undefined && caller !== ferret)
      throw new ApiError(403, 'a ferret can look up only its own PR', 'forbidden');
    const asked = queryValues(call.request, 'branch');
    if (asked.length > 1 || !asked.every(isUsableBranch))
      throw new ApiError(400, 'name at most one usable branch', 'invalid_request');

    const ferrets = deps.ferrets();
    const folder = (await ferrets?.workFolder(ferret as FerretId))?.folder;
    if (folder === undefined) return unavailable('no-folder');
    const accounts = await deps.accounts.list();
    const trees = ((await ferrets?.managedWorktrees?.()) ?? []).filter(tree => tree.removedAt === undefined);
    // The folder's own Git identity travels with the question: a work tree made by hand under a broad project is its repository's.
    const common = commonDirectoryFor(folder, (await deps.projects.ownershipOfFolder(folder)).commonDirectory, trees);
    const verdict = scopeOfFolder(
      folder,
      await deps.projects.list(),
      id => accounts.some(account => account.id === id),
      common,
      await deps.home?.(),
    );
    if (!verdict.ok) return unavailable(verdict.why);
    const tree = trees.find(each => folder === each.path || folder.startsWith(`${each.path}/`));
    // The branch the folder is on NOW (its own `.git/HEAD`), so a ferret in a hand-made checkout, or one that switched
    // branch, gets the right PR. Only when Ferrets cannot read it do we fall back to the branch a managed worktree was made on.
    const live = asked[0] === undefined ? await ferrets?.workBranch?.(ferret as FerretId) : undefined;
    if (asked[0] === undefined && live?.state === 'not-git') return unavailable('not-git');
    const branch = asked[0] ?? (live === undefined ? tree?.branch : live.state === 'branch' ? live.branch : undefined);
    if (branch === undefined) return unavailable('no-branch');
    return jsonResponse(
      FerretPullSchema.parse(
        await readFerretPull(deps.github, verdict.scope, branch, new Date(deps.nowMs()).toISOString()),
      ),
    );
  },
});

/**
 * `launch.parts`: ONE instruction part, the push → PR → CI loop, for a ferret whose folder is in a project linked to a
 * GitHub account that still exists. A ferret anywhere else is given nothing new. Never required: a failure here leaves
 * the launch as it was.
 */
export const prFlowLaunchParts = (deps: Pick<FerretPullDeps, 'projects' | 'accounts' | 'home'>): LaunchPartSource => ({
  async parts(spec): Promise<readonly LaunchPart[]> {
    const accounts = await deps.accounts.list();
    const verdict = scopeOfFolder(
      spec.folder,
      await deps.projects.list(),
      id => accounts.some(account => account.id === id),
      (await deps.projects.ownershipOfFolder(spec.folder)).commonDirectory,
      await deps.home?.(),
    );
    // `no-repo` is reached only after the account check, so it still means "linked".
    const linked = verdict.ok || verdict.why === 'no-repo';
    return linked ? [{ kind: 'instruction', id: PR_FLOW_PART_ID, text: PR_FLOW_INSTRUCTION }] : [];
  },
});
