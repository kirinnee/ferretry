import { z } from 'zod';
import {
  isUsableBranch,
  MAX_CHECK_NAME,
  MAX_REQUIRED_CHECKS,
  PULLS_CODES,
  type RequiredChecks,
} from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import type { ChecksScope } from './checks-on.ts';

/**
 * What branch protection answers: the older `contexts` names and the newer `checks` (a name and the app it comes from).
 * AT LEAST ONE of the two arrays must be there (an explicit empty array is an answer: nothing is required): a body with
 * neither says nothing about what is required, so it is `unknown`, never an empty set.
 */
const RequiredPayload = z
  .object({
    contexts: z.array(z.string()).optional(),
    checks: z.array(z.object({ context: z.string() })).optional(),
  })
  .refine(body => body.contexts !== undefined || body.checks !== undefined);

const unknown = (why: string): RequiredChecks => ({ kind: 'unknown', why });

/**
 * What `branch` requires, as a tagged answer (a bare list could not tell "nothing is required" from "could not see"):
 * - `required`: the names, sorted, each once (an empty list: protection holds no required check).
 * - `unprotected`: ONLY GitHub's own 404 saying `Branch not protected` or `Required status checks not enabled`.
 * - `unreadable`: a 403, or a 404 that is not one of those (the token has no admin rights, or cannot see the branch):
 *   the caller falls back to the spec's `Built check` names and says so.
 * - `unknown`: anything else (a server error, a timeout, a paused rate budget, a 401, an odd body or one with neither a `contexts` nor a `checks` array, a name that is empty or
 *   too long, more names than {@link MAX_REQUIRED_CHECKS}). Names are NEVER truncated or dropped: a shrunken set would let a
 *   merge through, so a set that does not fit is `unknown`. The caller does not judge on `unknown`.
 * Rulesets are not read (a declared gap).
 */
export async function readRequiredChecks(
  github: Pick<GithubClient, 'get'>,
  scope: ChecksScope,
  branch: string,
): Promise<RequiredChecks> {
  if (!isUsableBranch(branch)) return unknown('that branch name cannot be read');
  const path = `/repos/${scope.repo.owner}/${scope.repo.name}/branches/${encodeURIComponent(branch)}/protection/required_status_checks`;
  const read = await github.get({ project: scope.project, account: scope.account, path });
  if (!read.ok) {
    const failure = read.error;
    if (failure.code === PULLS_CODES.notFound && failure.unprotected === true) return { kind: 'unprotected' };
    if (failure.code === PULLS_CODES.notFound || failure.status === 403)
      return { kind: 'unreadable', why: 'this account cannot read the branch protection' };
    return unknown('GitHub did not answer the branch protection read');
  }
  const parsed = RequiredPayload.safeParse(read.value.body);
  if (!parsed.success) return unknown('GitHub answered branch protection in a shape that is not understood');
  const names = [...(parsed.data.contexts ?? []), ...(parsed.data.checks ?? []).map(check => check.context)];
  if (names.some(name => name.length === 0 || name.length > MAX_CHECK_NAME))
    return unknown('a required check has a name that cannot be kept');
  const distinct = [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (distinct.length > MAX_REQUIRED_CHECKS) return unknown('more required checks than can be kept');
  return { kind: 'required', names: distinct };
}
