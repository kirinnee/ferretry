import { useDocumentVisible } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ContextAnalysis, ContextScope } from '../../../contract/index.ts';
import { usageRoutes } from '../../api.ts';
import { DaemonCallError, type UsageClient } from '../../shell.ts';

export type ContextRead =
  | { readonly kind: 'loading'; readonly previous: ContextAnalysis | undefined }
  | { readonly kind: 'ready'; readonly analysis: ContextAnalysis }
  | { readonly kind: 'refused'; readonly why: string; readonly busy: boolean };

/** A refusal in its own words; a busy daemon (`context_busy`) is told from a broken one. */
export function refusalSentence(error: unknown): { why: string; busy: boolean } {
  if (error instanceof DaemonCallError) return { why: error.message, busy: error.code === 'context_busy' };
  return {
    why: error instanceof Error ? `The daemon's answer could not be read: ${error.message}` : 'The read failed.',
    busy: false,
  };
}

const POLL_MS = 5_000;

/**
 * The analysis of a ferret (or its pack), read again 5 s after each answer while the panel is on screen. A read that cut
 * itself short continues from the daemon's saved cursor; only a press on Recompute asks for `fresh`.
 */
export function useContextAnalysis(client: UsageClient, ferret: string, scope: ContextScope, shown = true) {
  const [read, setRead] = useState<ContextRead>({ kind: 'loading', previous: undefined });
  const latest = useRef<{ readonly key: string; readonly analysis: ContextAnalysis } | undefined>(undefined);
  const [round, setRound] = useState({ n: 0, fresh: false });
  const freshRound = useRef(0);
  const visible = useDocumentVisible() && shown;
  useEffect(() => {
    if (!visible || ferret === '') return;
    const controller = new AbortController();
    const api = usageRoutes(client);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const key = `${ferret}:${scope}`;
    setRead({ kind: 'loading', previous: latest.current?.key === key ? latest.current.analysis : undefined });
    const load = (): void => {
      const fresh = round.fresh && freshRound.current !== round.n;
      if (fresh) freshRound.current = round.n;
      api
        .context({
          params: { ferretId: ferret },
          query: { scope, ...(fresh ? { fresh: '1' } : {}) },
          quiet: true,
          signal: controller.signal,
        })
        .then(
          analysis => {
            if (controller.signal.aborted) return;
            latest.current = { key, analysis };
            setRead({ kind: 'ready', analysis });
          },
          (error: unknown) => {
            if (!controller.signal.aborted) setRead({ kind: 'refused', ...refusalSentence(error) });
          },
        )
        .finally(() => {
          if (!controller.signal.aborted) timer = setTimeout(load, POLL_MS);
        });
    };
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, ferret, scope, round, visible]);
  const reload = useCallback((fresh: boolean) => setRound(previous => ({ n: previous.n + 1, fresh })), []);
  return { read, reload };
}

/** Whether the panel is on screen: no ancestor is hidden, collapsed or `display: none` (a side pane, a tab). */
export function useContextPanelVisible(ferret: string) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (ferret === '' || ref.current === null) return;
    const ancestors: HTMLElement[] = [];
    for (let node: HTMLElement | null = ref.current; node !== null; node = node.parentElement) ancestors.push(node);
    const check = (): void =>
      setShown(
        ancestors.every(node => {
          const style = getComputedStyle(node);
          return !node.hidden && style.display !== 'none' && style.visibility !== 'hidden';
        }),
      );
    check();
    const observer = new MutationObserver(check);
    for (const node of ancestors) observer.observe(node, { attributes: true });
    window.addEventListener('resize', check);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', check);
    };
  }, [ferret]);
  return { ref, shown };
}
