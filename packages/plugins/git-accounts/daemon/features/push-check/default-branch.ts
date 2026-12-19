/**
 * WHICH REFS A FERRET MAY NOT PUSH TO (owner Q4: "helpers never merge; only a lead, with the owner's grant"). A push that
 * changes the default branch IS a merge with no pull request, so it needs the same grant a merge does.
 *
 * The SSH helper sees the repository a push goes to, never the branches in it; the pushed refs travel inside git's own
 * stream. So the daemon decides WHICH refs are off limits here and the helper (`cli/adapters/ssh.ts`) enforces it by
 * reading the command list git sends first, before ssh sends a byte.
 */
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../../contract/index.ts';

/** The branch names protected when GitHub cannot say which one is the default: the usual ones, so a doubt protects more. */
const USUAL_DEFAULTS = ['main', 'master', 'trunk', 'develop'] as const;

/** A branch name worth putting in a protected ref: no NUL, no whitespace, a bounded length (GitHub's own bound is 255). */
const USABLE = /^[^\0\s]{1,250}$/u;

export interface DefaultBranchDeps {
  readonly mayPushDefault: (ferret: string, project: ProjectInfo['id']) => Promise<boolean>;
  readonly defaultBranch: (account: GitAccount['id'], repository: string) => Promise<string | undefined>;
}

/**
 * The refs this push may not change, or `undefined` when it may change any (the ferret holds the owner's merge grant).
 * Never throws: a failure to read the grant is "no grant", and a failure to read the default branch protects the usual names.
 */
export async function defaultBranchRefs(
  deps: DefaultBranchDeps,
  ferret: string,
  project: ProjectInfo['id'],
  account: GitAccount['id'],
  repository: string,
): Promise<string[] | undefined> {
  const granted = await deps.mayPushDefault(ferret, project).catch(() => false);
  if (granted) return undefined;
  const named = await deps.defaultBranch(account, repository).catch(() => undefined);
  const names = named !== undefined && USABLE.test(named) ? [named] : USUAL_DEFAULTS;
  return names.map(name => `refs/heads/${name}`);
}
