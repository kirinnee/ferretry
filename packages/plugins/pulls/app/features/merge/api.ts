import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type EnqueueAnswer,
  EnqueueAnswerSchema,
  type ExpectedAccount,
  type MergeAnswer,
  MergeAnswerSchema,
  type MergeMethod,
  type MergeState,
  MergeStateSchema,
} from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import type { PullAddress } from '../compose/api.ts';

export type MergeClient = Pick<PluginClient, 'call'>;

const MERGE_ROUTE = 'POST /v1/pulls/:project/:repo/:number/merge';
const ENQUEUE_ROUTE = 'POST /v1/pulls/:project/:repo/:number/enqueue';
const STATE_ROUTE = 'GET /v1/pulls/:project/:repo/:number/merge-state';

const paramsOf = (address: PullAddress) => ({
  project: address.project,
  repo: repoSegment(address),
  number: String(address.number),
});

/** Whether the branch has a merge queue, where this pull request stands in it, and whether a review is missing. */
export async function readMergeState(client: MergeClient, address: PullAddress): Promise<MergeState> {
  return MergeStateSchema.parse(await client.call(STATE_ROUTE, { params: paramsOf(address) }));
}

/** Joins the merge queue. Never called twice for one tap: the hook holds the request id and the in-flight flag. */
export async function sendEnqueue(
  client: MergeClient,
  address: PullAddress,
  request: {
    readonly requestId: string;
    /** The head commit the page showed: the daemon refuses the join if the pull request has moved. */
    readonly sha: string;
    readonly account: ExpectedAccount;
    /** The person chose to go on although an earlier repo's PR of the card is still open. */
    readonly anyway?: boolean;
  },
): Promise<EnqueueAnswer> {
  const { requestId, ...body } = request;
  return EnqueueAnswerSchema.parse(
    await client.call(ENQUEUE_ROUTE, {
      params: paramsOf(address),
      body,
      headers: { 'x-fy-request-id': requestId },
    }),
  );
}

/** Sends ONE merge. Never called twice for one tap: the hook holds the request id and the in-flight flag. */
export async function sendMerge(
  client: MergeClient,
  address: PullAddress,
  request: {
    readonly requestId: string;
    readonly method: MergeMethod;
    /** The head commit the page showed: GitHub refuses the merge if the pull request has moved. */
    readonly sha: string;
    readonly account: ExpectedAccount;
    /** The person chose to go on although an earlier repo's PR of the card is still open. */
    readonly anyway?: boolean;
  },
): Promise<MergeAnswer> {
  const { requestId, ...body } = request;
  return MergeAnswerSchema.parse(
    await client.call(MERGE_ROUTE, {
      params: paramsOf(address),
      body,
      headers: { 'x-fy-request-id': requestId },
    }),
  );
}
