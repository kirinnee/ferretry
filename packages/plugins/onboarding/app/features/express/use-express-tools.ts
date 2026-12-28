/**
 * THE PROGRAMS EXPRESS INSTALLS, as one hook the whole flow shares: the machine's read of its tools (it carries the running job, so a reload
 * finds the job again: nothing is kept in the tab), a read again every few seconds while a job runs, and the one press. It uses the SAME two
 * calls as the tools page and decides nothing: `express-tools.ts` says what the reading means.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { InstallJob, ToolId, ToolsView, ToolWay } from '../../../contract/index.ts';
import { useToolsApi } from '../host-tools/host-tools-panel.tsx';
import { wordsOf } from './express-ops.ts';

const POLL_MS = 2_000;

type Pressed = { readonly ok: true; readonly job: InstallJob } | { readonly ok: false; readonly words: string };

export interface ExpressTools {
  /** The last reading; undefined until the machine answered once (or when it never does: the page then says nothing about tools). */
  readonly view: ToolsView | undefined;
  /** Reads again now (also keeps the answer). */
  readonly refresh: () => Promise<ToolsView | undefined>;
  /** The reader, for the shared pause hook. */
  readonly read: () => Promise<ToolsView>;
  readonly take: (view: ToolsView) => void;
  /** The one press: refused (the passkey was not given, or no right) is words, never a throw. */
  readonly press: (ids: readonly ToolId[], password?: string, way?: ToolWay, step?: 'nix') => Promise<Pressed>;
  /** The first read has come back (with a view, or without: the machine did not answer). */
  readonly settled: boolean;
  /** A press is on its way to the machine. */
  readonly pressing: boolean;
}

export function useExpressTools(client: PluginClient): ExpressTools {
  const { read, install } = useToolsApi(client);
  const [view, setView] = useState<ToolsView | undefined>();
  const [pressing, setPressing] = useState(false);
  const [settled, setSettled] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const take = useCallback((next: ToolsView): void => {
    if (live.current) setView(next);
  }, []);
  const refresh = useCallback(async (): Promise<ToolsView | undefined> => {
    try {
      const next = await read();
      take(next);
      return next;
    } catch {
      return undefined;
    } finally {
      if (live.current) setSettled(true);
    }
  }, [read, take]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const running = view?.job?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);
  const press = useCallback(
    async (ids: readonly ToolId[], password?: string, way?: ToolWay, step?: 'nix'): Promise<Pressed> => {
      setPressing(true);
      try {
        const job = await install(ids, password, way, step);
        if (live.current) setView(old => (old === undefined ? old : { ...old, job }));
        return { ok: true, job };
      } catch (cause) {
        return { ok: false, words: wordsOf(cause) };
      } finally {
        if (live.current) setPressing(false);
      }
    },
    [install],
  );
  return { view, refresh, read, take, press, pressing, settled };
}
