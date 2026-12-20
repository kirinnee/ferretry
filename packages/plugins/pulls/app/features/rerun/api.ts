import type { PluginClient } from '@ferretry/kernel/manifest';
import { type RerunAnswer, RerunAnswerSchema } from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import type { CiScope } from '../ci-run/ci-api.ts';

export type RerunClient = Pick<PluginClient, 'call'>;

const RERUN_ROUTE = 'POST /v1/pulls/:project/:repo/runs/:runId/rerun';

/** Sends ONE re-run. Never called twice for one tap: the hook holds the request id and the in-flight flag. */
export async function sendRerun(
  client: RerunClient,
  scope: CiScope,
  runId: number,
  requestId: string,
): Promise<RerunAnswer> {
  return RerunAnswerSchema.parse(
    await client.call(RERUN_ROUTE, {
      params: { project: scope.project, repo: repoSegment(scope.repo), runId: String(runId) },
      body: {},
      headers: { 'x-fy-request-id': requestId },
    }),
  );
}
