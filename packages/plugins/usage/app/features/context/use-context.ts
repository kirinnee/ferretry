import { useCallback, useEffect, useRef, useState } from 'react';
import type { ContextAnalysis, ContextScope } from '../../../contract/index.ts';
import { callRefusal, type UsageClient } from '../../shell.ts';
import { fetchContext } from './context-api.ts';

export type ContextRead =
  | { readonly kind: 'loading'; readonly previous: ContextAnalysis | undefined }
  | { readonly kind: 'ready'; readonly analysis: ContextAnalysis }
  | { readonly kind: 'refused'; readonly why: string; readonly busy: boolean };

/** Why a read failed, in a sentence a person can act on. */
export function refusalSentence(error: unknown): { why: string; busy: boolean } {
  const refusal = callRefusal(error);
  if (refusal?.code === 'context_busy') return { why: refusal.message, busy: true };
  if (refusal !== undefined) return { why: refusal.message, busy: false };
  return {
    why: error instanceof Error ? `The daemon's answer could not be read: ${error.message}` : 'The read failed.',
    busy: false,
  };
}

/**
 * The analysis of one ferret and scope. It reads when the ferret or scope changes and on `reload` (`fresh` reads the
 * transcripts again instead of the daemon's cache). While a read is under way the last answer stays on screen.
 */
export function useContextAnalysis(client: UsageClient, ferret: string, scope: ContextScope) {
  const [read, setRead] = useState<ContextRead>({ kind: 'loading', previous: undefined });
  const latest = useRef<{ readonly key: string; readonly analysis: ContextAnalysis } | undefined>(undefined);
  const [round, setRound] = useState({ n: 0, fresh: false });
  useEffect(() => {
    const controller = new AbortController();
    // The last answer stays up while the SAME question is read again; another ferret or scope shows no stale numbers.
    const key = `${ferret}:${scope}`;
    setRead({ kind: 'loading', previous: latest.current?.key === key ? latest.current.analysis : undefined });
    fetchContext(client, ferret, scope, round.fresh, controller.signal).then(
      analysis => {
        if (controller.signal.aborted) return;
        latest.current = { key, analysis };
        setRead({ kind: 'ready', analysis });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setRead({ kind: 'refused', ...refusalSentence(error) });
      },
    );
    return () => controller.abort();
  }, [client, ferret, scope, round]);
  const reload = useCallback((fresh: boolean) => setRound(previous => ({ n: previous.n + 1, fresh })), []);
  return { read, reload };
}
