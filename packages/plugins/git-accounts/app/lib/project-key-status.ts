import type { ProjectKeyStatus } from '@ferretry/plugin-projects/contract';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { GitKeyEndpoints } from '../../contract/index.ts';
import type { GitAccountsClient } from '../shell.tsx';

/** A linked account is not evidence that GitHub accepted a project key. Read the completed public record. */
export async function projectKeyStatus(
  client: GitAccountsClient,
  projectId: string,
  accounts: readonly string[],
): Promise<ProjectKeyStatus> {
  const answer = await endpointsClient(GitKeyEndpoints, client).projectKeys();
  const problem = answer.problems.find(each => each.projectId === projectId && accounts.includes(each.accountId));
  if (problem !== undefined) return { phase: 'failed', message: problem.message };
  if (
    accounts.length > 0 &&
    accounts.every(account =>
      answer.keys.some(key => key.projectId === projectId && key.accountId === account && key.complete),
    )
  )
    return { phase: 'ready' };
  return { phase: 'waiting' };
}
