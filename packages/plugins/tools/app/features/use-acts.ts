/**
 * The rows of a project's tools with a login, and the yes that lasts, read apart from the rest of the tab. A press changes a row at
 * once and the daemon's answer is what stays; another device's change or a yes spent by a run shows within a few seconds.
 */
import { useDocumentVisible } from '@ferretry/app/ui';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ToolsEndpoints, type ToolActsAnswer } from '../../contract/index.ts';
import type { ToolsClient } from '../lib/tools-api.ts';

const REFRESH_MS = 5_000;

export function useActs(
  client: ToolsClient,
  project: string | undefined,
): {
  readonly acts: ToolActsAnswer | undefined;
  /** The rows could not be read (and none were read before): the page says so once instead of showing nothing. */
  readonly failed: boolean;
  readonly reload: () => Promise<void>;
} {
  const [failed, setFailed] = useState(false);
  const [read, setRead] = useState<{ readonly project: string; readonly answer: ToolActsAnswer }>();
  const visible = useDocumentVisible();
  const reading = useRef(new Map<string, Promise<void>>());

  const load = useCallback(
    (wanted: string): Promise<void> => {
      const running = reading.current.get(wanted);
      if (running !== undefined) return running;
      const next = (async () => {
        try {
          const api = endpointsClient(ToolsEndpoints, client);
          setRead({ project: wanted, answer: await api.acts({ quiet: true, query: { project: wanted } }) });
          setFailed(false);
        } catch {
          // The last rows read stay on screen; the rest of the tab says what is wrong with the machine.
          setFailed(true);
        } finally {
          reading.current.delete(wanted);
        }
      })();
      reading.current.set(wanted, next);
      return next;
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
    acts: read !== undefined && read.project === project ? read.answer : undefined,
    failed,
    reload: useCallback(async () => {
      if (project !== undefined) await load(project);
    }, [load, project]),
  };
}
