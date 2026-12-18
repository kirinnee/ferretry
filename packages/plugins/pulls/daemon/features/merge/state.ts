/**
 * What the Merge button needs to know, read from GitHub's GraphQL when a pull request page opens (GraphQL has no ETag, so
 * nothing is cached): whether the branch has a merge queue, where this pull request stands in it, and whether a review the
 * account cannot give is missing. GitHub's own words are read to choose ours, and none is passed on.
 */
import { err, ok, type Result } from '@ferretry/std';
import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import { type MergeState, PULLS_CODES, QUEUE_STATES, type QueueState, type RepoRef } from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { z } from 'zod';

const MERGE_STATE_QUERY = `query MergeState($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      headRefOid
      isMergeQueueEnabled
      isInMergeQueue
      mergeQueueEntry { position state }
      reviewDecision
      viewerDidAuthor
      viewerCanMergeAsAdmin
    }
  }
}`;

const Pull = z.looseObject({
  id: z.string().min(1).max(200),
  headRefOid: z.string().regex(/^[0-9a-f]{7,64}$/u),
  isMergeQueueEnabled: z.boolean().nullish(),
  mergeQueueEntry: z.looseObject({ position: z.number().int().nullish(), state: z.string().nullish() }).nullish(),
  reviewDecision: z.string().nullish(),
  viewerDidAuthor: z.boolean().nullish(),
  viewerCanMergeAsAdmin: z.boolean().nullish(),
});
const Answer = z.looseObject({
  repository: z.looseObject({ pullRequest: Pull.nullish() }).nullish(),
});

/** What was read: the pull request's node id and head (an enqueue needs both) and the state the page shows. */
export interface MergeRead {
  readonly id: string;
  readonly headSha: string;
  readonly state: Omit<MergeState, 'fetchedAt'>;
}

/** A refusal the route turns into an HTTP answer. `message` is ours. */
export interface MergeStateRefusal {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

const DECISIONS = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  REVIEW_REQUIRED: 'review_required',
} as const;

const queueStateOf = (word: string | null | undefined): QueueState => {
  const lower = (word ?? '').toLowerCase();
  return (QUEUE_STATES as readonly string[]).includes(lower) ? (lower as QueueState) : 'queued';
};

export async function readMergeState(
  github: Pick<GithubClient, 'graphql'>,
  account: GitAccountId,
  repo: Pick<RepoRef, 'owner' | 'name'>,
  number: number,
): Promise<Result<MergeRead, MergeStateRefusal>> {
  const read = await github.graphql(account, MERGE_STATE_QUERY, { owner: repo.owner, name: repo.name, number });
  if (!read.ok) {
    const { code, message } = read.error;
    return err({
      status: code === PULLS_CODES.paused ? 503 : code === PULLS_CODES.notFound ? 404 : 502,
      code,
      message,
    });
  }
  const parsed = Answer.safeParse(read.value);
  const pull = parsed.success ? parsed.data.repository?.pullRequest : undefined;
  if (parsed.success === false || pull === undefined || pull === null) {
    return err({ status: 404, code: PULLS_CODES.notFound, message: 'GitHub does not have that pull request' });
  }
  const entry = pull.mergeQueueEntry;
  const position = entry?.position ?? undefined;
  return ok({
    id: pull.id,
    headSha: pull.headRefOid,
    state: {
      queue: {
        enabled: pull.isMergeQueueEnabled === true || (entry !== undefined && entry !== null),
        ...(entry === undefined || entry === null || position === undefined || position < 1
          ? {}
          : { entry: { position, state: queueStateOf(entry.state) } }),
      },
      approval: {
        decision: DECISIONS[pull.reviewDecision as keyof typeof DECISIONS] ?? 'none',
        viewerIsAuthor: pull.viewerDidAuthor === true,
        canBypass: pull.viewerCanMergeAsAdmin === true,
      },
    },
  });
}
