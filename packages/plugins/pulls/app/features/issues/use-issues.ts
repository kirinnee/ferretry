/**
 * The Issues section, the live half: one read, then a re-read every five minutes while the tab is visible (the watcher's
 * slowest pace: issues change slowly, and the daemon answers from conditional reads, so a repeat of an unchanged answer
 * costs GitHub nothing). Only the newest read counts.
 */
import { useRead } from '@ferretry/app';
import type { IssuesAnswer } from '../../../contract/index.ts';
import { type PullsClient, pullsApi, reasonOf } from '../../lib/client.ts';

export const ISSUES_REFRESH_MS = 5 * 60_000;

export type IssuesReading =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'ready'; readonly answer: IssuesAnswer; readonly stale?: string };

export function useIssues(client: PullsClient, project: string): IssuesReading {
  const api = pullsApi(client);
  const { value, error } = useRead(call => api.issues({ params: { project }, quiet: true, ...call }), [api, project], {
    every: ISSUES_REFRESH_MS,
    onReturn: true,
  });
  if (value !== undefined)
    return error === undefined
      ? { status: 'ready', answer: value }
      : { status: 'ready', answer: value, stale: reasonOf(error) };
  return error === undefined ? { status: 'loading' } : { status: 'failed', message: reasonOf(error) };
}
