import { useRead } from '@ferretry/app';
import type { PosterAnswer } from '../../../contract/index.ts';
import { type PullAddress, type PullsClient, pullParams, pullsApi } from '../../lib/client.ts';

/**
 * The account a post goes out as (id and login), read once per PR and again on `recheck` (the daemon said it changed).
 * `null`: it could not be read (the project has no account to post as); `undefined`: still being read.
 */
export function usePoster(client: PullsClient, address: PullAddress) {
  const api = pullsApi(client);
  const { project, owner, name, number } = address;
  const { value, error, refresh } = useRead(
    call => api.poster({ params: pullParams({ project, owner, name, number }), ...call }),
    [api, project, owner, name, number],
  );
  const poster: PosterAnswer | null | undefined = error === undefined ? value : null;
  return { poster, recheck: () => void refresh() };
}
