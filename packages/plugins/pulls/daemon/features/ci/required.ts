import { z } from 'zod';
import { isUsableBranch, MAX_CHECK_NAME, MAX_REQUIRED_CHECKS } from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import type { ChecksScope } from './checks-on.ts';

/** What branch protection answers: the older `contexts` names and the newer `checks` (a name and the app it comes from). */
const RequiredPayload = z.object({
  contexts: z.array(z.string()).optional(),
  checks: z.array(z.object({ context: z.string() })).optional(),
});

/**
 * The check names `branch` requires, sorted, each once. Unprotected (404), refused (401/403: the token has no admin
 * rights on the repository), paused, failed or unreadable all read `[]`, as does a name that is empty or too long. At
 * most {@link MAX_REQUIRED_CHECKS} names. The caller (the round judge) refuses an empty list, so a miss here never
 * lets a merge through; it stops the loop and says why.
 */
export async function readRequiredChecks(
  github: Pick<GithubClient, 'get'>,
  scope: ChecksScope,
  branch: string,
): Promise<readonly string[]> {
  if (!isUsableBranch(branch)) return [];
  const path = `/repos/${scope.repo.owner}/${scope.repo.name}/branches/${encodeURIComponent(branch)}/protection/required_status_checks`;
  const read = await github.get({ project: scope.project, account: scope.account, path });
  if (!read.ok) return [];
  const parsed = RequiredPayload.safeParse(read.value.body);
  if (!parsed.success) return [];
  const names = [...(parsed.data.contexts ?? []), ...(parsed.data.checks ?? []).map(check => check.context)];
  return [...new Set(names.filter(name => name.length > 0 && name.length <= MAX_CHECK_NAME))]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_REQUIRED_CHECKS);
}
