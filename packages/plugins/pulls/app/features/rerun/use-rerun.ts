import { useCallback, useEffect, useRef, useState } from 'react';
import type { CiRun } from '../../../contract/wire.ts';
import type { CiScope } from '../ci-run/ci-api.ts';
import { failureOf, isReceiptUnsure } from '../compose/api.ts';
import { type PullsClient, pullsApi, repoParams } from '../../lib/client.ts';

/** One phase at a time: the screen draws exactly this. `attempt` is the attempt that was red when it was sent. */
export type RerunPhase =
  | { readonly status: 'idle' }
  | { readonly status: 'sending' }
  | { readonly status: 'started'; readonly attempt: number }
  | { readonly status: 'unknown'; readonly attempt: number }
  | { readonly status: 'failed'; readonly message: string };

function mintRequestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid !== undefined) return uuid;
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`
    .slice(0, 40)
    .padEnd(16, '0');
}

/** The phase the person sees: a started or unknown re-run ends when GitHub shows a later attempt than the one it was sent for. */
export const shownPhase = (phase: RerunPhase, run: Pick<CiRun, 'attempt'>): RerunPhase =>
  (phase.status === 'started' || phase.status === 'unknown') && run.attempt > phase.attempt
    ? { status: 'idle' }
    : phase;

/**
 * Re-running as a state machine, so a double tap cannot re-run twice: `sending` blocks a second call here (a ref, so it holds
 * before React draws the disabled button), the daemon answers a repeat of the same request id with the first result, and the id
 * is kept for the same run and attempt (a retry after a lost answer is a repeat). A refusal that certainly sent nothing frees
 * the id. Only GitHub's own answer is `started`; a call that may have reached it is `unknown`, never "failed".
 */
export function useRerun(
  client: PullsClient,
  scope: CiScope,
  run: Pick<CiRun, 'id' | 'attempt'>,
  hooks: { readonly onSent: () => void },
) {
  const [phase, setPhase] = useState<RerunPhase>({ status: 'idle' });
  const busy = useRef(false);
  const held = useRef<{ readonly key: string; readonly id: string } | undefined>(undefined);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { onSent } = hooks;
  const { id: runId, attempt } = run;

  const rerun = useCallback(async (): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setPhase({ status: 'sending' });
    const key = JSON.stringify([scope.project, scope.repo.owner, scope.repo.name, runId, attempt]);
    if (held.current?.key !== key) held.current = { key, id: mintRequestId() };
    const settle = (next: RerunPhase): void => {
      if (alive.current) setPhase(next);
    };
    try {
      const answer = await pullsApi(client).rerun({
        params: { ...repoParams(scope), runId: String(runId) },
        body: {},
        headers: { 'x-fy-request-id': held.current.id },
      });
      settle(answer.kind === 'sent' ? { status: 'started', attempt } : { status: 'unknown', attempt });
      onSent();
    } catch (cause) {
      const failure = failureOf(cause);
      if (failure.carrier || isReceiptUnsure(failure)) {
        settle({ status: 'unknown', attempt });
        onSent();
      } else {
        // A refusal that certainly sent nothing: a new tap is a new request.
        held.current = undefined;
        settle({ status: 'failed', message: failure.message });
      }
    } finally {
      busy.current = false;
    }
  }, [client, scope, runId, attempt, onSent]);
  return { phase, rerun };
}

/** Whether this device believes it can reach the network. A convenience only: the call itself is the proof. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => globalThis.navigator?.onLine !== false);
  useEffect(() => {
    const on = (): void => setOnline(true);
    const off = (): void => setOnline(false);
    globalThis.addEventListener('online', on);
    globalThis.addEventListener('offline', off);
    return () => {
      globalThis.removeEventListener('online', on);
      globalThis.removeEventListener('offline', off);
    };
  }, []);
  return online;
}
