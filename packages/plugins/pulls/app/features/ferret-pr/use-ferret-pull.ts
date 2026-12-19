/**
 * A ferret's own PR and CI, live (P12): one read when the strip mounts, a read again at once when the daemon says a
 * project's PRs changed (`pulls.changed`), and a slow beat while the tab is visible. Only the newest read counts. A read
 * that fails keeps the last good answer: a flaky connection never blanks a red CI.
 */
import { useDocumentVisible } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useRef, useState } from 'react';
import { FERRET_PULL_ROUTE, FerretPullSchema, type FerretPull, PullsChanged } from '../../../contract/index.ts';

export type FerretPullClient = Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>;

/** Under a minute: the daemon's own watch is the fast path, this only covers an event that was missed. */
const BEAT_MS = 45_000;

const readFerretPull = async (client: FerretPullClient, ferret: string, signal?: AbortSignal): Promise<FerretPull> =>
  FerretPullSchema.parse(
    await client.call(FERRET_PULL_ROUTE, { params: { ferret }, quiet: true, ...(signal ? { signal } : {}) }),
  );

export function useFerretPull(client: FerretPullClient, ferret: string | undefined): FerretPull | undefined {
  const [answer, setAnswer] = useState<FerretPull | undefined>(undefined);
  const visible = useDocumentVisible();
  const project = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (ferret === undefined || !visible) return undefined;
    let current: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      current?.abort();
      const mine = new AbortController();
      current = mine;
      void readFerretPull(client, ferret, mine.signal).then(
        next => {
          if (mine.signal.aborted) return;
          // An answer that could not look anything up (`unknown`) never replaces one that did.
          if (next.outcome !== 'unknown') setAnswer(next);
          project.current = next.outcome === 'unavailable' ? undefined : next.project;
          timer = setTimeout(read, BEAT_MS);
        },
        () => {
          if (!mine.signal.aborted) timer = setTimeout(read, BEAT_MS);
        },
      );
    };
    read();
    const cancel = client.subscribe?.(PullsChanged, change => {
      if (project.current === undefined || change.project === project.current) read();
    });
    return () => {
      current?.abort();
      if (timer !== undefined) clearTimeout(timer);
      cancel?.();
    };
  }, [client, ferret, visible]);

  return answer;
}
