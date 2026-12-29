import { STEP_UP_REFUSAL_CODE } from '@ferretry/app/ui';
import { useCallback, useRef, useState } from 'react';
import type { ExpectedAccount, MergeMethod, MergeRequest } from '../../../contract/index.ts';
import { type PullAddress, type PullsClient, pullParams, pullsApi } from '../../lib/client.ts';
import { failureOf, isAccountChanged, isReceiptUnsure } from '../compose/api.ts';

/** One phase at a time: the screen draws exactly this. */
export type MergePhase =
  | { readonly status: 'idle' }
  | { readonly status: 'sending' }
  | { readonly status: 'merged' }
  /** GitHub put it in the merge queue (`position` is GitHub's spot, when it said one). */
  | { readonly status: 'queued'; readonly position?: number }
  | { readonly status: 'unknown' }
  | { readonly status: 'failed'; readonly message: string };

/** What a tap does: merge now, or join the merge queue. */
export type MergeAction =
  | {
      readonly kind: 'merge';
      readonly method: MergeMethod;
      readonly anyway?: boolean;
      /** Pressed on a card: what else was drawn there. */
      readonly card?: NonNullable<MergeRequest['card']>;
    }
  | { readonly kind: 'queue'; readonly anyway?: boolean };

/** The passkey was put off, so nothing was sent to GitHub. */
const PASSKEY_PUT_OFF = 'Not merged: it needs your passkey.';

function mintRequestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid !== undefined) return uuid;
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`
    .slice(0, 40)
    .padEnd(16, '0');
}

/**
 * Merging (or joining the queue) as a state machine, so a double tap cannot send twice: `sending` blocks a second call here
 * (a ref, so it holds before React draws the disabled button), the daemon answers a repeat of the same request id with the
 * first result, and the id is kept while the action, the head commit and the account are the same (a retry after a lost
 * answer is a repeat). Only GitHub's own "merged" or "queued" counts; a call that may have reached it is `unknown`, never
 * "failed".
 */
export function useMerge(
  client: PullsClient,
  address: PullAddress,
  account: ExpectedAccount | null | undefined,
  hooks: { readonly onChanged: () => void; readonly onAccountChanged: () => void },
) {
  const [phase, setPhase] = useState<MergePhase>({ status: 'idle' });
  const busy = useRef(false);
  const held = useRef<{ readonly key: string; readonly id: string } | undefined>(undefined);
  const { onChanged, onAccountChanged } = hooks;

  const send = useCallback(
    async (action: MergeAction, sha: string): Promise<void> => {
      if (busy.current || account === undefined || account === null) return;
      busy.current = true;
      setPhase({ status: 'sending' });
      const key = JSON.stringify([address, action, sha, account.id]);
      if (held.current?.key !== key) held.current = { key, id: mintRequestId() };
      try {
        const requestId = held.current.id;
        const api = pullsApi(client);
        const params = pullParams(address);
        const headers = { 'x-fy-request-id': requestId };
        const anyway = action.anyway === true ? { anyway: true } : {};
        const answer =
          action.kind === 'queue'
            ? await api.enqueue({ params, headers, body: { sha, account, ...anyway } })
            : await api.merge({
                params,
                headers,
                body: {
                  method: action.method,
                  sha,
                  account,
                  ...anyway,
                  ...(action.card === undefined ? {} : { card: action.card }),
                },
              });
        if (answer.kind === 'merged') {
          held.current = undefined;
          setPhase({ status: 'merged' });
        } else if (answer.kind === 'queued') {
          held.current = undefined;
          setPhase({ status: 'queued', ...(answer.position === undefined ? {} : { position: answer.position }) });
        } else setPhase({ status: 'unknown' });
        onChanged();
      } catch (cause) {
        const failure = failureOf(cause);
        if (isAccountChanged(failure)) {
          onAccountChanged();
          setPhase({ status: 'failed', message: failure.message });
        } else if (failure.carrier || isReceiptUnsure(failure)) {
          setPhase({ status: 'unknown' });
          onChanged();
        } else {
          // A refusal that certainly sent nothing: the same id may be sent again after the person fixes the cause.
          held.current = undefined;
          setPhase({
            status: 'failed',
            // The daemon names the grant behind it, which is not what was pressed here.
            message: failure.code === STEP_UP_REFUSAL_CODE ? PASSKEY_PUT_OFF : failure.message,
          });
          if (action.kind === 'merge' && action.card !== undefined) onChanged();
          else if (failure.code?.startsWith('pulls_merge_stale')) onChanged();
        }
      } finally {
        busy.current = false;
      }
    },
    [client, address, account, onChanged, onAccountChanged],
  );
  const merge = useCallback(
    (method: MergeMethod, sha: string, anyway = false) => send({ kind: 'merge', method, anyway }, sha),
    [send],
  );
  const mergeCard = useCallback(
    (method: MergeMethod, sha: string, card: NonNullable<MergeRequest['card']>) =>
      send({ kind: 'merge', method, card }, sha),
    [send],
  );
  const enqueue = useCallback((sha: string, anyway = false) => send({ kind: 'queue', anyway }, sha), [send]);
  const clear = useCallback(() => setPhase({ status: 'idle' }), []);
  return { phase, merge, mergeCard, enqueue, clear };
}
