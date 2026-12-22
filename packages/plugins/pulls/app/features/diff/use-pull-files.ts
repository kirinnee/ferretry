import { useRead } from '@ferretry/app';
import { useEffect, useRef } from 'react';
import { budgetSentence, type PullFilesAnswer, type RepoRef } from '../../../contract/index.ts';
import { pullParams, pullsApi, type PullsClient } from '../../lib/client.ts';

type FilesState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly answer: PullFilesAnswer }
  | { readonly status: 'failed'; readonly message: string };

/** What a refusal says to the person: GitHub's pause in the one sentence every screen uses, anything else as worded. */
export function describeFailure(cause: unknown, formatTime: (ms: number) => string): string {
  const failure = cause as { code?: unknown; body?: { pausedUntilMs?: unknown }; message?: unknown } | null;
  if (failure?.code === 'pulls_paused') {
    const until = failure.body?.pausedUntilMs;
    return budgetSentence(typeof until === 'number' ? formatTime(until) : 'the limit resets');
  }
  return typeof failure?.message === 'string' && failure.message !== ''
    ? failure.message
    : 'The files could not be loaded.';
}

const localTime = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * Loads a PR's files. A change of PR starts over; `reload` reads again (a `304` costs GitHub nothing), and so does a
 * change of `outside` (the PR page counts the changes the daemon saw, so the diff follows a push without a press).
 */
export function usePullFiles(
  client: PullsClient,
  project: string,
  { owner, name }: Pick<RepoRef, 'owner' | 'name'>,
  number: number,
  outside = 0,
) {
  const api = pullsApi(client);
  const { value, error, reload, refresh } = useRead(
    call => api.files({ params: pullParams({ project, owner, name, number }), ...call }),
    [api, project, owner, name, number],
  );
  const seen = useRef(outside);
  useEffect(() => {
    if (seen.current === outside) return;
    seen.current = outside;
    void refresh();
  }, [outside, refresh]);
  const state: FilesState =
    error !== undefined
      ? { status: 'failed', message: describeFailure(error, localTime) }
      : value === undefined
        ? { status: 'loading' }
        : { status: 'ready', answer: value };
  return { state, reload } as const;
}
