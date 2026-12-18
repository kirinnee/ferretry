/** Issues, the wire half: three calls, each parsed whole by the contract's schema (a shape the daemon did not mean is an error). */
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type IssuePageAnswer,
  IssuePageAnswerSchema,
  type IssuesAnswer,
  IssuesAnswerSchema,
  type MadeCardAnswer,
  MadeCardAnswerSchema,
} from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';

export type IssuesClient = Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>;

export interface IssueAddress {
  readonly project: string;
  readonly owner: string;
  readonly name: string;
  readonly number: number;
}

const params = (address: IssueAddress) => ({
  project: address.project,
  repo: repoSegment(address),
  number: String(address.number),
});

/** A quiet read (the section refreshes by itself). */
export async function readIssues(client: IssuesClient, project: string, signal?: AbortSignal): Promise<IssuesAnswer> {
  return IssuesAnswerSchema.parse(
    await client.call('GET /v1/pulls/:project/issues', {
      params: { project },
      quiet: true,
      ...(signal ? { signal } : {}),
    }),
  );
}

export async function readIssuePage(client: IssuesClient, address: IssueAddress): Promise<IssuePageAnswer> {
  return IssuePageAnswerSchema.parse(
    await client.call('GET /v1/pulls/:project/:repo/issues/:number', { params: params(address) }),
  );
}

/** Sends ONE "make a card". Never called twice for one tap: the hook holds the request id and the in-flight flag. */
export async function sendMakeCard(
  client: IssuesClient,
  address: IssueAddress,
  requestId: string,
): Promise<MadeCardAnswer> {
  return MadeCardAnswerSchema.parse(
    await client.call('POST /v1/pulls/:project/:repo/issues/:number/task', {
      params: params(address),
      body: {},
      headers: { 'x-fy-request-id': requestId },
    }),
  );
}
