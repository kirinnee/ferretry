/**
 * The one write a merge is: `PUT .../pulls/N/merge` through Git accounts' seam, pinned to the head commit the person saw.
 * No token (the seam places it); GitHub's text is only READ to choose our own sentence, except on a merge card, which has no page around it and
 * says GitHub's own reason whole, as a quote ({@link cardRefusalOf}); no retry: a call that may have reached GitHub answers `unknown`, never "did not merge".
 */
import type { GitAccountId, GitAccountsApi, MergeMethod } from '@ferretry/plugin-git-accounts/contract';
import { codeOfRefusal, MERGE_CODES, PULLS_CODES, refusedSentence, whyRefused } from '../../../contract/index.ts';
import type { PostRefusal, Settled } from '../post/send.ts';

export interface Merged {
  readonly sha?: string;
}
type Sent = Settled<Merged, PostRefusal>;
/** A send that certainly sent nothing: the one shape every kind of write refuses with. */
export type Refused = Extract<Settled<never, PostRefusal>, { readonly kind: 'refused' }>;

const refuse = (status: number, code: string, message: string): Refused => ({
  kind: 'refused',
  refusal: { status, code, message },
});

/** GitHub's reason is a sentence or two; more of it is not a reason. */
const REASON_CHARS = 400;

/** GitHub's own words. */
const messageOf = (body: unknown): string =>
  typeof (body as { message?: unknown } | null)?.message === 'string' ? (body as { message: string }).message : '';

/** What a status that is not a merge says, in our own words. */
export function refusalOf(status: number, body: unknown): Refused {
  const said = messageOf(body);
  switch (status) {
    case 401:
      return refuse(403, PULLS_CODES.signedOut, refusedSentence(PULLS_CODES.signedOut) ?? '');
    case 403: {
      const why = whyRefused(403, body);
      if (why === 'org-blocked' || why === 'sso-needed') {
        const code = codeOfRefusal(why, 403);
        return refuse(403, code, refusedSentence(code) ?? '');
      }
      return refuse(403, PULLS_CODES.denied, 'GitHub did not let this account merge here');
    }
    case 404:
      return refuse(404, PULLS_CODES.notFound, 'GitHub does not have that, or this account cannot see it');
    case 409:
      return refuse(
        409,
        MERGE_CODES.staleHead,
        'The pull request changed after you opened it. Reload it, check the new commits, and merge again.',
      );
    case 405:
      if (/merge queue/iu.test(said))
        return refuse(
          405,
          MERGE_CODES.useGitHub,
          'This repository merges through GitHub’s queue. Reload the page: Merge will join it.',
        );
      if (/review/iu.test(said))
        return refuse(405, MERGE_CODES.needsReviewer, 'It needs another reviewer: a required review is still missing.');
      if (/status check|checks? (?:are|is|have)|required status/iu.test(said))
        return refuse(405, MERGE_CODES.checksPending, 'The required checks have not passed yet.');
      return refuse(
        405,
        MERGE_CODES.notMergeable,
        'GitHub says it cannot be merged right now: there may be conflicts or a branch rule. Check it on GitHub.',
      );
    case 422:
      return refuse(
        422,
        MERGE_CODES.methodNotAllowed,
        'This repository does not allow that way of merging. Pick another method.',
      );
    case 429:
      return refuse(429, PULLS_CODES.paused, 'GitHub asked for a pause');
    default:
      return refuse(502, PULLS_CODES.github, 'GitHub answered with an error');
  }
}

/** What a merge card says of the same answer: which account it was, and GitHub's own reason. */
function cardRefusalOf(status: number, body: unknown, login: string): Refused {
  const ours = refusalOf(status, body);
  const { code } = ours.refusal;
  if (code === PULLS_CODES.paused) return ours;
  const said = messageOf(body).replaceAll(/\s+/gu, ' ').trim().slice(0, REASON_CHARS);
  const reason = said === '' ? ours.refusal.message : `GitHub says: “${said}”`;
  return refuse(ours.refusal.status, code, `GitHub did not let @${login} merge it. ${reason}`);
}

export async function sendMerge(
  accounts: Pick<GitAccountsApi, 'mergePull'>,
  target: { readonly account: GitAccountId; readonly owner: string; readonly name: string; readonly number: number },
  request: { readonly method: MergeMethod; readonly sha: string },
  /** Pressed on a card, as this login. */
  cardAs?: string,
): Promise<Sent> {
  const answer = await accounts.mergePull(target.account, {
    owner: target.owner,
    name: target.name,
    number: target.number,
    method: request.method,
    sha: request.sha,
  });
  if (answer.status === 200) {
    const body = answer.body as { merged?: unknown; sha?: unknown } | null;
    // Only GitHub's own `merged: true` counts. A 200 that says anything else may or may not have merged.
    if (body?.merged !== true) return { kind: 'unknown' };
    const sha = typeof body.sha === 'string' && /^[0-9a-f]{7,64}$/u.test(body.sha) ? body.sha : undefined;
    return { kind: 'done', value: sha === undefined ? {} : { sha } };
  }
  if (answer.status >= 200 && answer.status < 300) return { kind: 'unknown' };
  return cardAs === undefined
    ? refusalOf(answer.status, answer.body)
    : cardRefusalOf(answer.status, answer.body, cardAs);
}
