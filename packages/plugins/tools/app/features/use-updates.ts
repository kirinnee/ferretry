/**
 * The versions of one project's tools, read apart from the rest of the tab: the first read asks Nix for each version and can
 * take a while, and nothing else should wait for it. A read in flight is never joined by a second one.
 */
import { useDocumentVisible } from '@ferretry/app/ui';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ToolsEndpoints, type ToolUpdatesAnswer } from '../../contract/index.ts';
import type { ToolsClient } from '../lib/tools-api.ts';

const REFRESH_MS = 10_000;

export function useUpdates(
  client: ToolsClient,
  project: string | undefined,
): { readonly updates: ToolUpdatesAnswer | undefined; readonly reload: () => Promise<void> } {
  const [read, setRead] = useState<{ readonly project: string; readonly answer: ToolUpdatesAnswer }>();
  const visible = useDocumentVisible();
  const reading = useRef(new Map<string, Promise<void>>());
  // Asked again while a read runs: it may have started before the act that asks, so one more follows it.
  const again = useRef(new Set<string>());

  // Settles once an answer read after this call is drawn, so a row is never put back to what it was before an act.
  const load = useCallback(
    (wanted: string): Promise<void> => {
      const api = endpointsClient(ToolsEndpoints, client);
      const running = reading.current.get(wanted);
      if (running !== undefined) {
        again.current.add(wanted);
        return running;
      }
      const read = (async () => {
        try {
          do {
            again.current.delete(wanted);
            setRead({ project: wanted, answer: await api.updates({ quiet: true, query: { project: wanted } }) });
          } while (again.current.has(wanted));
        } catch {
          // The rest of the tab says what is wrong with the machine; the last versions read stay on screen.
        } finally {
          reading.current.delete(wanted);
        }
      })();
      reading.current.set(wanted, read);
      return read;
    },
    [client],
  );

  useEffect(() => {
    if (!visible || project === undefined) return undefined;
    void load(project);
    const timer = setInterval(() => void load(project), REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [load, project, visible]);

  return {
    // Another project's answer is never drawn under this one's name.
    updates: read !== undefined && read.project === project ? read.answer : undefined,
    reload: useCallback(async () => {
      if (project !== undefined) await load(project);
    }, [load, project]),
  };
}
