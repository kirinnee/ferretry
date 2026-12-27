/**
 * The project a ferret works in, as the DAEMON decides it from the ferret's folder (`GET /v1/pulls/for-ferret/:ferret/project`).
 * The ferret's own PR names a project only when its folder is one repository on a branch; a ferret started in the folder ABOVE its
 * repositories (the ordinary case) has no PR answer and still has a project, so the panel asks this one.
 */
import { useRead } from '@ferretry/app';
import type { FerretProject } from '../../../contract/index.ts';
import { type PullsClient, pullsApi } from '../../lib/client.ts';

/** The answer, and why the newest read failed (`undefined` while it did not): a failed read must be said, not read as "still reading". */
export function useFerretProject(
  client: PullsClient,
  ferret: string | undefined,
): { readonly project: FerretProject | undefined; readonly failed: boolean } {
  const api = pullsApi(client);
  const { value, error } = useRead(
    async call =>
      ferret === undefined ? undefined : await api.projectForFerret({ params: { ferret }, quiet: true, ...call }),
    [api, ferret],
    { every: 45_000, onReturn: true },
  );
  return { project: value, failed: error !== undefined };
}
