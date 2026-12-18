/**
 * The one write joining a merge queue is: `enqueuePullRequest` through Git accounts' seam (fixed mutation text, the token
 * placed by the seam), pinned to the head the person saw. No GitHub text is passed on (an error's words are READ to
 * choose our own sentence) and nothing is retried: a call that may have reached GitHub answers `unknown`.
 */
import type { GitAccountId, GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import { MERGE_CODES } from '../../../contract/index.ts';
import type { PostRefusal, Settled } from '../post/send.ts';
import { type Refused, refusalOf } from './send.ts';

export interface Queued {
  readonly position?: number;
}
type Sent = Settled<Queued, PostRefusal>;

const refuse = (status: number, code: string, message: string): Refused => ({
  kind: 'refused',
  refusal: { status, code, message },
});

/** GitHub's own words (GraphQL errors), read only to pick one of ours. */
const wordsOf = (body: unknown): string => {
  const errors = (body as { errors?: unknown } | null)?.errors;
  return Array.isArray(errors)
    ? errors
        .map(each =>
          typeof (each as { message?: unknown })?.message === 'string' ? (each as { message: string }).message : '',
        )
        .join(' ')
    : '';
};

/** What a GraphQL error says, in our own words: GitHub validated and said no ("nothing was queued"), or the pull request was already in. */
function graphqlRefusal(said: string): Sent {
  // GitHub saying it is already in the queue is the yes the person wanted: nothing is refused, there is just no spot to show.
  if (/already.*(in|on).*queue/iu.test(said)) return { kind: 'done', value: {} };
  if (/expected head|head oid|head sha/iu.test(said))
    return refuse(
      409,
      MERGE_CODES.staleHead,
      'The pull request changed after you opened it. Reload it, check the new commits, and try again.',
    );
  if (/review|approv/iu.test(said))
    return refuse(405, MERGE_CODES.needsReviewer, 'It needs another reviewer: a required review is still missing.');
  if (/status check|checks?\b/iu.test(said))
    return refuse(405, MERGE_CODES.checksPending, 'The required checks have not passed yet.');
  if (/merge queue|not.*enabled|queue/iu.test(said))
    return refuse(405, MERGE_CODES.noQueue, 'This branch has no merge queue to join.');
  return refuse(
    405,
    MERGE_CODES.notMergeable,
    'GitHub says it cannot join the queue right now: there may be conflicts or a branch rule. Check it on GitHub.',
  );
}

export async function sendEnqueue(
  accounts: Pick<GitAccountsApi, 'enqueuePull'>,
  target: { readonly account: GitAccountId; readonly pullRequestId: string },
  request: { readonly sha: string },
): Promise<Sent> {
  const answer = await accounts.enqueuePull(target.account, { pullRequestId: target.pullRequestId, sha: request.sha });
  if (answer.status !== 200) return refusalOf(answer.status, answer.body);
  const body = answer.body as {
    data?: { enqueuePullRequest?: { mergeQueueEntry?: { position?: unknown } | null } | null } | null;
  } | null;
  const entry = body?.data?.enqueuePullRequest?.mergeQueueEntry;
  if (entry !== undefined && entry !== null) {
    const position = entry.position;
    return {
      kind: 'done',
      value: typeof position === 'number' && Number.isSafeInteger(position) && position >= 1 ? { position } : {},
    };
  }
  const said = wordsOf(body);
  // Errors and no entry: GitHub refused. Neither: the answer says nothing either way, so it is not known.
  return said === '' ? { kind: 'unknown' } : graphqlRefusal(said);
}
