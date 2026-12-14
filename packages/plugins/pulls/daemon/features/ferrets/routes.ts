import path from 'node:path';
import {
  type CallContext,
  decodeParameter,
  jsonResponse,
  NoEffectError,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectInfo, ProjectsApi } from '@ferretry/plugin-projects/contract';
import {
  FerretChoicesAnswerSchema,
  type FerretRef,
  MAX_FERRET_CHOICES,
  PULLS_CODES,
  type RepoRef,
} from '../../../contract/index.ts';
import { parseRepoSegment } from '../../../contract/repo-segment.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { resolveTarget, sameRepo } from '../files/target.ts';

export interface FerretChoiceServices {
  readonly github: Pick<GithubClient, 'get'>;
  readonly projects: Pick<ProjectsApi, 'find'>;
  readonly accounts: Pick<GitAccountsApi, 'list'>;
  /** Ferrets, or nothing when it is not there: then no ferret is offered and the quote can still go to the comment. */
  readonly ferrets: () => Pick<FerretsApi, 'list' | 'repoWorktrees'> | undefined;
}

const param = (call: CallContext, name: string): string => decodeParameter(call.params.get(name) ?? '') ?? '';

/** The repository's common git directory: the identity its checkouts share (the same rule Tidy lists worktrees by). */
function commonDirectoryOf(project: ProjectInfo, repo: RepoRef): string | undefined {
  const held = project.repos?.find(candidate => candidate.provider === 'github' && sameRepo(candidate.remote, repo));
  if (held === undefined) return undefined;
  return held.path === '.' && project.git !== undefined
    ? project.git.commonDirectory
    : path.join(project.path, held.path, '.git');
}

/**
 * `GET /v1/pulls/:project/:repo/:number/ferrets`: where a quote can be sent. The ferrets standing in a checkout of the pull
 * request's own branch come first; `preferred` names one only when it is the only one. Every other live ferret of the
 * project follows, so the person can still pick. Ids and callsigns only; nothing a ferret said.
 */
export function ferretChoicesRoute(services: FerretChoiceServices): RouteHandler {
  return async call => {
    const named = parseRepoSegment(param(call, 'repo'));
    const number = Number(param(call, 'number'));
    if (named === undefined || !Number.isSafeInteger(number) || number < 1 || number > 2_147_483_647)
      throw new NoEffectError(400, 'that is not a repository and pull request number', PULLS_CODES.refused);
    const repo = { provider: 'github', ...named } as const;
    const target = await resolveTarget(services, param(call, 'project'), repo);
    if (!target.ok) throw new NoEffectError(target.status, target.message, target.code);

    const pull = await services.github.get({
      project: target.project,
      account: target.account,
      path: `/repos/${repo.owner}/${repo.name}/pulls/${String(number)}`,
    });
    const ref = pull.ok ? (pull.value.body as { head?: { ref?: unknown } } | null)?.head?.ref : undefined;
    const branch = typeof ref === 'string' ? ref.slice(0, 255) : '';

    const ferrets = services.ferrets();
    const project = await services.projects.find(target.project as never);
    if (ferrets === undefined || project === undefined)
      return jsonResponse(FerretChoicesAnswerSchema.parse({ branch, ferrets: [] }));

    const commonDirectory = commonDirectoryOf(project, repo);
    const [live, listing] = await Promise.all([
      ferrets.list({ live: true }),
      commonDirectory === undefined || ferrets.repoWorktrees === undefined
        ? undefined
        : ferrets.repoWorktrees(commonDirectory).catch(() => undefined),
    ]);
    const names = new Map(live.map(ferret => [ferret.id as string, ferret.name as string]));
    const standing = new Map<string, { onBranch: boolean; working: boolean }>();
    for (const row of listing?.worktrees ?? [])
      for (const stood of row.ferrets ?? []) {
        if (!stood.active || !names.has(stood.id)) continue;
        const before = standing.get(stood.id);
        standing.set(stood.id, {
          onBranch: (before?.onBranch ?? false) || (branch !== '' && row.live.branch === branch),
          working: (before?.working ?? false) || stood.activity === 'working',
        });
      }
    // A live ferret of this project that stands in no listed checkout is still the project's: it can be picked.
    for (const ferret of live)
      if (!standing.has(ferret.id) && (ferret.projectId as string | undefined) === project.id)
        standing.set(ferret.id, { onBranch: false, working: false });

    const choices: FerretRef[] = [...standing.entries()]
      .map(([id, state]) => ({ id, name: names.get(id) ?? id, ...state }))
      .sort((a, b) => Number(b.onBranch) - Number(a.onBranch) || a.name.localeCompare(b.name))
      .slice(0, MAX_FERRET_CHOICES);
    const onBranch = choices.filter(choice => choice.onBranch);
    return jsonResponse(
      FerretChoicesAnswerSchema.parse({
        branch,
        ...(onBranch.length === 1 ? { preferred: (onBranch[0] as FerretRef).id } : {}),
        ferrets: choices,
      }),
    );
  };
}
