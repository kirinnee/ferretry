/** The tab's data: read on open, then read again every few seconds while the page is on screen, so a new request shows by itself. */
import { isStepUpRefusal, useDocumentVisible } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { readTools, reasonOf, type ToolsClient, type ToolsRead } from '../lib/tools-api.ts';

export const REFRESH_MS = 10_000;

export interface ToolsState {
  readonly data: ToolsRead | undefined;
  readonly error: string | undefined;
  /** The daemon wants "it's you" first; `confirm` is the person's press that asks for the passkey. */
  readonly stepUp: boolean;
  readonly confirm: () => void;
  readonly reload: () => void;
}

export function useTools(client: ToolsClient): ToolsState {
  const [data, setData] = useState<ToolsRead>();
  const [error, setError] = useState<string>();
  const [stepUp, setStepUp] = useState(false);
  const visible = useDocumentVisible();
  // Only the newest read draws: a slow older answer never replaces a newer one.
  const latest = useRef(0);

  const load = useCallback(
    async (quiet: boolean) => {
      latest.current += 1;
      const turn = latest.current;
      try {
        const next = await readTools(client, quiet);
        if (turn !== latest.current) return;
        setData(next);
        setError(undefined);
        setStepUp(false);
      } catch (reason) {
        if (turn !== latest.current) return;
        if (isStepUpRefusal(reason)) setStepUp(true);
        else setError(reasonOf(reason));
      }
    },
    [client],
  );

  useEffect(() => {
    if (!visible) return undefined;
    void load(true);
    const timer = setInterval(() => void load(true), REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [load, visible]);

  return {
    data,
    error,
    stepUp,
    confirm: useCallback(() => void load(false), [load]),
    reload: useCallback(() => void load(true), [load]),
  };
}
