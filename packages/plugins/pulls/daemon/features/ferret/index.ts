import { ferretOf } from '@ferretry/core-gate/contract';
import type { CallContext, FerretId } from '@ferretry/kernel/contract';
import { ApiError, queryValues } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import type { FerretsApi, LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectId, ProjectsApi } from '@ferretry/plugin-projects/contract';
import {
  FERRET_PULL_WORDS,
  FerretFolderSchema,
  type FerretPull,
  ferretProjectStatus,
  ferretRepoStatus,
  type WatchOverview,
  FerretPullEndpoints,
  isUsableBranch,
  MERGE_CARD_INSTRUCTION,
  MERGE_DECIDE_INSTRUCTION,
  PR_FLOW_INSTRUCTION,
  PR_FLOW_PART_ID,
} from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { readFerretPull } from './read.ts';
import { commonDirectoryFor, projectOfFolder, scopeOfFolder, standsIn } from './scope.ts';

export interface FerretPullDeps {
  readonly github: Pick<GithubClient, 'get' | 'getAll'>;
  readonly projects: Pick<ProjectsApi, 'list' | 'ownershipOfFolder'>;
  readonly accounts: Pick<GitAccountsApi, 'list'>;
  /** Ferrets, when it is there: a ferret's own work folder and the managed worktrees. */
  readonly ferrets: () => Pick<FerretsApi, 'workFolder' | 'workBranch' | 'managedWorktrees'> | undefined;
  readonly nowMs: () => number;
  /** What the watch holds, read without telling it that somebody looks (it asks GitHub nothing). */
  readonly watched: () => Promise<WatchOverview>;
}

const unavailable = (why: keyof typeof FERRET_PULL_WORDS) =>
  ({ outcome: 'unavailable', why, message: FERRET_PULL_WORDS[why] }) as const;

/** Said instead of "not known" when the project has several and the folder is above them. */
const above = (count: number) =>
  `This folder is above the ${String(count)} repositories of its project. Go into one (cd) and ask again, or run: fy project status`;

/** The ferret a call is about: itself, when a ferret asks. `allowed` are the query names the route knows. */
function askedFerret(call: CallContext, ferret: string, allowed: readonly string[]): FerretId {
  for (const name of call.request.query.keys())
    if (!allowed.includes(name)) throw new ApiError(400, `unknown parameter ${name}`, 'unknown_parameter');
  if (ferret.length > 128) throw new ApiError(400, 'the ferret id is not usable', 'invalid_request');
  const caller = ferretOf(call);
  if (caller !== undefined && caller !== ferret)
    throw new ApiError(403, 'a ferret can look up only its own PR', 'forbidden');
  return ferret as FerretId;
}

/** `GET /v1/pulls/for-ferret/:ferret`: the ferret's branch PR and CI; `…/project`: its project. A ferret may ask only about itself. */
export const ferretPullRoutes = (deps: FerretPullDeps) => {
  /** What a folder is: its Git identity travels with it, so a work tree made by hand under a broad project is its repository's. */
  const placeOf = async (folder: string) => {
    const trees = ((await deps.ferrets()?.managedWorktrees?.()) ?? []).filter(tree => tree.removedAt === undefined);
    const ownership = await deps.projects.ownershipOfFolder(folder);
    const projects = await deps.projects.list();
    const common = commonDirectoryFor(folder, ownership.commonDirectory, trees);
    const project = projectOfFolder(folder, projects, common, ownership.home);
    return { folder, trees, projects, common, home: ownership.home, project };
  };

  return serveEndpoints(FerretPullEndpoints, {
    forFerret: async ({ call, params }) => {
      const ferret = askedFerret(call, params.ferret, ['branch', 'folder']);
      const asked = queryValues(call.request, 'branch');
      if (asked.length > 1 || !asked.every(isUsableBranch))
        throw new ApiError(400, 'name at most one usable branch', 'invalid_request');
      const standing = queryValues(call.request, 'folder');
      if (standing.length > 1 || !standing.every(each => FerretFolderSchema.safeParse(each).success))
        throw new ApiError(400, 'name at most one folder', 'invalid_request');

      const ferrets = deps.ferrets();
      const folder = (await ferrets?.workFolder(ferret))?.folder;
      if (folder === undefined) return unavailable('no-folder');
      const own = await placeOf(folder);
      // Where the ferret stands now, when that is in its own folder and in the same project; else its own folder, as ever.
      const now =
        standing[0] !== undefined && standing[0] !== folder && standsIn(folder, standing[0])
          ? await placeOf(standing[0])
          : own;
      const place = now.project !== undefined && now.project.id === own.project?.id ? now : own;
      const accounts = await deps.accounts.list();
      const verdict = scopeOfFolder(
        place.folder,
        place.projects,
        id => accounts.some(account => account.id === id),
        place.common,
        place.home,
      );
      if (!verdict.ok) {
        const several =
          verdict.why === 'no-repo' && standing.length > 0 && place.project !== undefined
            ? ferretProjectStatus(place.project, undefined).repos.length
            : 0;
        return several > 1 ? { ...unavailable(verdict.why), message: above(several) } : unavailable(verdict.why);
      }
      const tree = place.trees.find(each => standsIn(each.path, place.folder));
      // The branch the folder is on NOW (its own `.git/HEAD`), so a ferret in a hand-made checkout, or one that switched
      // branch, gets the right PR. Only when Ferrets cannot read it do we fall back to the branch a managed worktree was made on.
      // Of another folder than the ferret's own, only what `fy` read there and sent is its branch: never the own folder's.
      if (asked[0] === undefined && place !== own) return unavailable('no-branch');
      const live = asked[0] === undefined ? await ferrets?.workBranch?.(ferret) : undefined;
      if (asked[0] === undefined && live?.state === 'not-git') return unavailable('not-git');
      const branch =
        asked[0] ?? (live === undefined ? tree?.branch : live.state === 'branch' ? live.branch : undefined);
      if (branch === undefined) return unavailable('no-branch');
      const answer = await readFerretPull(deps.github, verdict.scope, branch, new Date(deps.nowMs()).toISOString());
      return standing.length === 0 ? answer : await withMain(deps, answer);
    },

    projectForFerret: async ({ call, params }) => {
      const folder = (await deps.ferrets()?.workFolder(askedFerret(call, params.ferret, [])))?.folder;
      if (folder === undefined) return unavailable('no-folder');
      const { project } = await placeOf(folder);
      if (project === undefined) return unavailable('no-project');
      return ferretProjectStatus(
        project,
        (await deps.watched()).projects.find(each => each.project === project.id),
      );
    },
  });
};

/** The answer, and on the repository's default branch how that one stands, out of what the watch holds. */
async function withMain(deps: Pick<FerretPullDeps, 'watched'>, answer: FerretPull): Promise<FerretPull> {
  if (answer.outcome !== 'none' && answer.outcome !== 'unknown') return answer;
  const { projects } = await deps.watched();
  const wanted = `${answer.repo.owner}/${answer.repo.name}`.toLowerCase();
  const held = projects
    .find(each => each.project === answer.project)
    ?.repos.find(({ repo }) => `${repo.owner}/${repo.name}`.toLowerCase() === wanted);
  return held?.main?.branch === answer.branch ? { ...answer, main: ferretRepoStatus(held) } : answer;
}

/**
 * `launch.parts`: ONE instruction part, the push → PR → CI loop, for a ferret whose folder is in a project linked to a
 * GitHub account that still exists. A ferret anywhere else is given nothing new. Never required: a failure here leaves
 * the launch as it was.
 */
export const prFlowLaunchParts = (deps: {
  readonly projects: Pick<ProjectsApi, 'list' | 'ownershipOfFolder' | 'mergeConsent'>;
  readonly accounts: FerretPullDeps['accounts'];
}): LaunchPartSource => ({
  async parts(spec): Promise<readonly LaunchPart[]> {
    const accounts = await deps.accounts.list();
    const ownership = await deps.projects.ownershipOfFolder(spec.folder);
    const projects = await deps.projects.list();
    const verdict = scopeOfFolder(
      spec.folder,
      projects,
      id => accounts.some(account => account.id === id),
      ownership.commonDirectory,
      ownership.home,
    );
    // `no-repo` is reached only after the account check, so it still means "linked".
    if (!verdict.ok && verdict.why !== 'no-repo') return [];
    const project = projectOfFolder(spec.folder, projects, ownership.commonDirectory, ownership.home)?.id;
    // Not read is not said: a card would stand without its Merge.
    const merging =
      project === undefined
        ? 'never'
        : await deps.projects.mergeConsent(project as ProjectId).catch(() => 'never' as const);
    const merge =
      merging === 'never' ? undefined : merging === 'ask' ? MERGE_CARD_INSTRUCTION : MERGE_DECIDE_INSTRUCTION;
    const text = merge === undefined ? PR_FLOW_INSTRUCTION : `${PR_FLOW_INSTRUCTION}\n${merge}`;
    return [{ kind: 'instruction', id: PR_FLOW_PART_ID, text }];
  },
});
