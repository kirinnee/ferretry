/**
 * The Releases section, the live half: one read, then a re-read every minute while the tab is visible, and at once when the
 * daemon says this project's PRs changed (a merge is what makes something ready to release). The daemon answers from
 * conditional reads, so a repeat of an unchanged answer costs GitHub nothing. Only the newest read counts.
 */
import { useRead, whileVisible } from '@ferretry/app';
import { useEffect } from 'react';
import { PullsChanged, type ReleasesAnswer } from '../../../contract/index.ts';
import { type PullsClient, pullsApi, reasonOf } from '../../lib/client.ts';

const REFRESH_MS = 60_000;

export type ReleasesReading =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'ready'; readonly answer: ReleasesAnswer; readonly stale?: string };

export function useReleases(client: PullsClient, project: string): ReleasesReading {
  const api = pullsApi(client);
  const { value, error, refresh } = useRead(
    call => api.releases({ params: { project }, quiet: true, ...call }),
    [api, project],
    { every: REFRESH_MS, onReturn: true },
  );
  useEffect(() => {
    const changed = whileVisible(() => void refresh());
    return client.subscribe?.(PullsChanged, change => {
      if (change.project === project) changed();
    });
  }, [client, project, refresh]);
  if (value !== undefined)
    return error === undefined
      ? { status: 'ready', answer: value }
      : { status: 'ready', answer: value, stale: reasonOf(error) };
  return error === undefined ? { status: 'loading' } : { status: 'failed', message: reasonOf(error) };
}
