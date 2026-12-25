/**
 * THE LIVE SPEND OF ONE FERRET, for its Info › Usage card: `GET /v1/usage/cost?under=<ferret>` read while the card is open.
 *
 * Every figure is an API-equivalent estimate (the daemon says so in `note`); a ferret the daemon has not read yet is
 * `pending` with a sentence, never a 0, and a daemon that cannot answer is `unavailable`, which the card says in words.
 */
import { usePanelOnScreen } from '@ferretry/app/ui';
import { useEffect, useRef, useState } from 'react';
import { type CostFigure, type CostSession, costWords, type LiveCost, LiveCostSchema } from '../../contract/index.ts';
import { usdText } from '../features/context/format.ts';
import type { UsageClient } from '../shell.ts';

/** How often the figures are read again while the card is open. */
const LIVE_COST_POLL_MS = 10_000;

export type LiveSpend =
  | { readonly kind: 'loading' }
  | { readonly kind: 'read'; readonly cost: LiveCost; readonly own: CostSession | undefined }
  | { readonly kind: 'unavailable' };

export const fetchLiveCost = async (client: UsageClient, under: string, signal?: AbortSignal): Promise<LiveCost> =>
  LiveCostSchema.parse(
    await client.call('GET /v1/usage/cost', {
      query: { under },
      // The card reads on its own when it opens: an unlock prompt waits for something the person does.
      quiet: true,
      ...(signal === undefined ? {} : { signal }),
    }),
  );

/**
 * `~$0.12`: the `~` marks every figure as an estimate, a `*` a floor (some calls had no price, or — for a total, given its
 * `coverage` — some session is not counted yet), `unpriced (n)` calls with no price at all, never $0. One rule for every reader.
 */
export const spendText = (
  figure: CostFigure,
  coverage?: LiveCost['coverage'],
  detail = false,
  partial = false,
): string => costWords(figure, coverage, usdText, detail, partial);

export function useLiveSpend(client: UsageClient, subject: string | undefined): LiveSpend {
  const [spend, setSpend] = useState<LiveSpend>({ kind: 'loading' });
  // Not read while the panel is not on show; read once at once when it is shown again, the last answer standing meanwhile.
  const onScreen = usePanelOnScreen();
  const readFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (subject === undefined || !onScreen) return;
    const abort = new AbortController();
    const read = (): void => {
      fetchLiveCost(client, subject, abort.signal).then(
        cost => {
          if (!abort.signal.aborted)
            setSpend({ kind: 'read', cost, own: cost.sessions.find(session => String(session.id) === subject) });
        },
        () => {
          if (!abort.signal.aborted) setSpend({ kind: 'unavailable' });
        },
      );
    };
    if (readFor.current !== subject) setSpend({ kind: 'loading' });
    readFor.current = subject;
    read();
    const timer = setInterval(read, LIVE_COST_POLL_MS);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [client, subject, onScreen]);
  return spend;
}
