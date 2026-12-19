/** The Releases section, the wire half: one read per project, parsed whole by the contract's schema. */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ReleasesAnswerSchema, type ReleasesAnswer } from '../../../contract/index.ts';

export type ReleasesClient = Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>;

const ROUTE = 'GET /v1/pulls/:project/releases';

/** A quiet read (the section refreshes by itself); a shape the daemon did not mean is refused, never drawn wrong. */
export async function readReleases(
  client: ReleasesClient,
  project: string,
  signal?: AbortSignal,
): Promise<ReleasesAnswer> {
  return ReleasesAnswerSchema.parse(
    await client.call(ROUTE, { params: { project }, quiet: true, ...(signal ? { signal } : {}) }),
  );
}
