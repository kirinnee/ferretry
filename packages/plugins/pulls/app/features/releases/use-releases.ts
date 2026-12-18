/**
 * The Releases section, the live half: one read, then a re-read every minute while the tab is visible, and at once when the
 * daemon says this project's PRs changed (a merge is what makes something ready to release). The daemon answers from
 * conditional reads, so a repeat of an unchanged answer costs GitHub nothing. Only the newest read counts.
 */
import { useDocumentVisible } from '@ferretry/app';
import { useEffect, useState } from 'react';
import { PullsChanged, type ReleasesAnswer } from '../../../contract/index.ts';
import { readReleases, type ReleasesClient } from './api.ts';

const REFRESH_MS = 60_000;

export type ReleasesReading =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'ready'; readonly answer: ReleasesAnswer; readonly stale?: string };

const reasonOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

export function useReleases(client: ReleasesClient, project: string): ReleasesReading {
  const [reading, setReading] = useState<ReleasesReading>({ status: 'loading' });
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
      void readReleases(client, project, mine.signal).then(
        answer => {
          if (mine.signal.aborted) return;
          setReading({ status: 'ready', answer });
          timer = setTimeout(read, REFRESH_MS);
        },
        (cause: unknown) => {
          if (mine.signal.aborted) return;
          setReading(previous =>
            previous.status === 'ready'
              ? { ...previous, stale: reasonOf(cause) }
              : { status: 'failed', message: reasonOf(cause) },
          );
          timer = setTimeout(read, REFRESH_MS);
        },
      );
    };
    read();
    const cancel = client.subscribe?.(PullsChanged, change => {
      if (change.project === project) read();
    });
    return () => {
      current?.abort();
      if (timer !== undefined) clearTimeout(timer);
      cancel?.();
    };
  }, [client, project, visible]);
  return reading;
}
