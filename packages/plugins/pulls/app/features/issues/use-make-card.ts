import { useCallback, useRef, useState } from 'react';
import type { MadeCardAnswer } from '../../../contract/index.ts';
import { type PullAddress, type PullsClient, pullParams, pullsApi } from '../../lib/client.ts';
import { failureOf, isReceiptUnsure } from '../compose/api.ts';

type IssueAddress = PullAddress;

/** One phase at a time: the page draws exactly this. */
export type MakeCardPhase =
  | { readonly status: 'idle' }
  | { readonly status: 'sending' }
  | { readonly status: 'made'; readonly card: MadeCardAnswer }
  | { readonly status: 'unsure' }
  | { readonly status: 'failed'; readonly message: string };

function mintRequestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid !== undefined) return uuid;
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`
    .slice(0, 40)
    .padEnd(16, '0');
}

/**
 * "Make a task" as a state machine, so a double tap cannot make two: `sending` blocks a second call here (a ref, so it holds
 * before React draws the disabled button), and the daemon answers a repeat of one request id with the first answer. The id is
 * kept until the daemon answers or refuses for certain; a call that may have reached it is `unsure`, and pressing again is a
 * repeat of the same request.
 */
export function useMakeCard(client: PullsClient, address: IssueAddress, hooks: { readonly onMade: () => void }) {
  const [phase, setPhase] = useState<MakeCardPhase>({ status: 'idle' });
  const busy = useRef(false);
  const held = useRef<string | undefined>(undefined);
  const { onMade } = hooks;
  const make = useCallback(async (): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setPhase({ status: 'sending' });
    held.current ??= mintRequestId();
    try {
      const card = await pullsApi(client).makeCard({
        params: pullParams(address),
        body: {},
        headers: { 'x-fy-request-id': held.current },
      });
      held.current = undefined;
      setPhase({ status: 'made', card });
      onMade();
    } catch (cause) {
      const failure = failureOf(cause);
      const message = cause instanceof Error && cause.message !== '' ? cause.message : 'The task could not be made.';
      if (failure.carrier || isReceiptUnsure(failure)) setPhase({ status: 'unsure' });
      else {
        held.current = undefined;
        setPhase({ status: 'failed', message });
      }
    } finally {
      busy.current = false;
    }
  }, [client, address, onMade]);
  return { phase, make };
}
