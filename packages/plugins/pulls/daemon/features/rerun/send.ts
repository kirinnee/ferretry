/**
 * The one write a re-run is: `POST .../actions/runs/{id}/rerun-failed-jobs` through the GitHub client (one rate budget, the
 * account seam places the token). No token here, no GitHub text passed on (a status and a few phrases are READ to choose
 * our own sentence), no retry: a call that may have reached GitHub answers `unknown`, never "did not start".
 */
import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import { PULLS_CODES, RERUN_CODES } from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import type { PostRefusal, Settled } from '../post/send.ts';

type Sent = Settled<Record<string, never>, PostRefusal>;

const refuse = (status: number, code: string, message: string, pausedUntilMs?: number): Sent => ({
  kind: 'refused',
  refusal: { status, code, message, ...(pausedUntilMs === undefined ? {} : { pausedUntilMs }) },
});

/** GitHub's own words, read only to pick one of ours. */
const messageOf = (body: unknown): string =>
  typeof (body as { message?: unknown } | null)?.message === 'string' ? (body as { message: string }).message : '';

/** What a status that is not a start says, in our own words. */
function refusalOf(status: number, body: unknown): Sent {
  const said = messageOf(body);
  switch (status) {
    case 401:
      return refuse(403, PULLS_CODES.denied, 'GitHub did not let this account re-run checks here');
    case 403:
      if (/already running|in progress|still running/iu.test(said))
        return refuse(409, RERUN_CODES.alreadyRunning, 'This run is still going. Wait for it to end, then re-run it.');
      if (/too old|expired|older than|retention|cannot be retried|can't be retried/iu.test(said))
        return refuse(409, RERUN_CODES.expired, 'This run is too old for GitHub to run again. Push a new commit.');
      return refuse(403, PULLS_CODES.denied, 'GitHub did not let this account re-run checks here');
    case 404:
      return refuse(404, PULLS_CODES.notFound, 'GitHub does not have that run, or this account cannot see it');
    case 409:
      return refuse(409, RERUN_CODES.alreadyRunning, 'This run is still going. Wait for it to end, then re-run it.');
    case 422:
      return refuse(
        422,
        RERUN_CODES.nothingFailed,
        'GitHub says no job in this run failed, so there is nothing to re-run.',
      );
    case 429:
      return refuse(429, PULLS_CODES.paused, 'GitHub asked for a pause');
    default:
      return refuse(502, PULLS_CODES.github, 'GitHub answered with an error');
  }
}

export async function sendRerun(
  github: Pick<GithubClient, 'write'>,
  target: { readonly account: GitAccountId; readonly owner: string; readonly name: string; readonly runId: number },
): Promise<Sent> {
  const outcome = await github.write(target.account, 'rest', {
    path: `/repos/${target.owner}/${target.name}/actions/runs/${target.runId}/rerun-failed-jobs`,
  });
  if (outcome.kind === 'unsent')
    return outcome.failure.code === PULLS_CODES.paused
      ? refuse(429, outcome.failure.code, outcome.failure.message, outcome.failure.pausedUntilMs)
      : refuse(502, outcome.failure.code, outcome.failure.message);
  if (outcome.kind === 'unknown') return { kind: 'unknown' };
  // GitHub answers 201 when the failed jobs are queued again (even if that answer used up the allowance). Any other 2xx
  // may or may not have started them.
  if (outcome.status === 201) return { kind: 'done', value: {} };
  if (outcome.status >= 200 && outcome.status < 300) return { kind: 'unknown' };
  if (outcome.paused !== undefined)
    return refuse(429, PULLS_CODES.paused, outcome.paused.message, outcome.paused.pausedUntilMs);
  return refusalOf(outcome.status, outcome.body);
}
