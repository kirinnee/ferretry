/**
 * A ferret's own PR and CI, live (P12): one read when the strip mounts, a read again at once when the daemon says a
 * project's PRs changed (`pulls.changed`), and a slow beat while the tab is visible. Only the newest read counts. A read
 * that fails keeps the last good answer: a flaky connection never blanks a red CI.
 */
import { useRead, whileVisible } from '@ferretry/app';
import { useEffect, useRef, useState } from 'react';
import { type FerretPull, PullsChanged } from '../../../contract/index.ts';
import { type PullsClient, pullsApi } from '../../lib/client.ts';

/** Under a minute: the daemon's own watch is the fast path, this only covers an event that was missed. */
const BEAT_MS = 45_000;

export function useFerretPull(client: PullsClient, ferret: string | undefined): FerretPull | undefined {
  const api = pullsApi(client);
  const { value, refresh } = useRead(
    async call =>
      ferret === undefined ? undefined : await api.forFerret({ params: { ferret }, quiet: true, ...call }),
    [api, ferret],
    { every: BEAT_MS, onReturn: true },
  );
  // An answer that could not look anything up (`unknown`) never replaces one that did.
  const [answer, setAnswer] = useState<FerretPull | undefined>(undefined);
  const project = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (value === undefined) return;
    if (value.outcome !== 'unknown') setAnswer(value);
    project.current = value.outcome === 'unavailable' ? undefined : value.project;
  }, [value]);
  useEffect(() => {
    const changed = whileVisible(() => void refresh());
    return client.subscribe?.(PullsChanged, change => {
      if (project.current === undefined || change.project === project.current) changed();
    });
  }, [client, refresh]);
  return answer;
}
