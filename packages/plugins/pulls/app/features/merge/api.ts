import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type ExpectedAccount,
  type MergeAnswer,
  MergeAnswerSchema,
  type MergeMethod,
} from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import type { PullAddress } from '../compose/api.ts';

export type MergeClient = Pick<PluginClient, 'call'>;

const MERGE_ROUTE = 'POST /v1/pulls/:project/:repo/:number/merge';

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
  },
): Promise<MergeAnswer> {
  const { requestId, ...body } = request;
  return MergeAnswerSchema.parse(
    await client.call(MERGE_ROUTE, {
      params: { project: address.project, repo: repoSegment(address), number: String(address.number) },
      body,
      headers: { 'x-fy-request-id': requestId },
    }),
  );
}
