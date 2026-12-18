/**
 * The Issues section, the live half: one read, then a re-read every five minutes while the tab is visible (the watcher's
 * slowest pace: issues change slowly, and the daemon answers from conditional reads, so a repeat of an unchanged answer
 * costs GitHub nothing). Only the newest read counts.
 */
import { useDocumentVisible } from '@ferretry/app';
import { useEffect, useState } from 'react';
import type { IssuesAnswer } from '../../../contract/index.ts';
import { reasonOf } from '../../lib/client.ts';
import { type IssuesClient, readIssues } from './api.ts';

export const ISSUES_REFRESH_MS = 5 * 60_000;

export type IssuesReading =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'ready'; readonly answer: IssuesAnswer; readonly stale?: string };

export function useIssues(client: IssuesClient, project: string): IssuesReading {
  const [reading, setReading] = useState<IssuesReading>({ status: 'loading' });
  const visible = useDocumentVisible();
  useEffect(() => {
    if (!visible) return undefined;
    let current: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      current?.abort();
      const mine = new AbortController();
      current = mine;
      void readIssues(client, project, mine.signal).then(
        answer => {
          if (mine.signal.aborted) return;
          setReading({ status: 'ready', answer });
          timer = setTimeout(read, ISSUES_REFRESH_MS);
        },
        (cause: unknown) => {
          if (mine.signal.aborted) return;
          setReading(previous =>
            previous.status === 'ready'
              ? { ...previous, stale: reasonOf(cause) }
              : { status: 'failed', message: reasonOf(cause) },
          );
          timer = setTimeout(read, ISSUES_REFRESH_MS);
        },
      );
    };
    read();
    return () => {
      current?.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, project, visible]);
  return reading;
}
