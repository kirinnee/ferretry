/**
 * THE LIVE SPEND OF ONE FERRET, for its Info › Usage card: `GET /v1/usage/cost?under=<ferret>` read while the card is open.
 *
 * Every figure is an API-equivalent estimate (the daemon says so in `note`); a ferret the daemon has not read yet is
 * `pending` with a sentence, never a 0, and a daemon that cannot answer is `unavailable`, which the card says in words.
 */
import { useEffect, useState } from 'react';
import { type CostFigure, type CostSession, costWords, type LiveCost, LiveCostSchema } from '../../contract/index.ts';
import { usdText } from '../features/context/format.ts';
import { feedConnected, listenFor, PacedLoop, readFailed, readOk, restingWait } from '../features/live/paced-loop.ts';
import type { UsageClient } from '../shell.ts';

/**
 * What an answer SAYS, without the moment it was computed: `computedAt` differs on every read, so comparing whole answers called every
 * read "changed" and no confirm read ever followed an event read that found the old number.
 */
export const costContent = (cost: LiveCost): string => JSON.stringify({ ...cost, computedAt: null });

/** How often the figures are read again while the card is open and the event feed is not connected. */
const LIVE_COST_POLL_MS = 10_000;

export type LiveSpend =
  | { readonly kind: 'loading' }
  | { readonly kind: 'read'; readonly cost: LiveCost; readonly own: CostSession | undefined }
  | { readonly kind: 'unavailable' };

const fetchLiveCost = async (client: UsageClient, under: string, signal?: AbortSignal): Promise<LiveCost> =>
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
  useEffect(() => {
    if (subject === undefined) return;
    setSpend({ kind: 'loading' });
    let running = true;
    let lastText: string | undefined;
    // One loop reads for this card: the daemon's "something moved" event brings the next read forward (at most one per 2.5 s). Events only make it faster: the timer is today's 10 s while a ferret runs, and a
    // minute only where nothing runs and the feed is connected.
    // One small answer from a table already held: the read is not costly, and what it took on the wire (a relay can add 100 ms) must not
    // space it out 50 times (5 s: the line said the new number 6 s after a write, measured).
    const loop = new PacedLoop({
      // An event read that found nothing new may have come before the daemon re-read the file: one more read, a gap later.
      confirmUnchanged: true,
      // Events only make the card FASTER: while a ferret runs the timer keeps today's 10 s, and the slow minute is for a card where
      // nothing runs.
      fallbackMs: () =>
        restingWait({
          running,
          connected: feedConnected(client),
          runningMs: LIVE_COST_POLL_MS,
          idleMs: LIVE_COST_POLL_MS,
        }),
      read: async signal => {
        let changed = true;
        try {
          const cost = await fetchLiveCost(client, subject, signal);
          if (signal.aborted) return readOk(false, false);
          running = cost.sessions.some(session => session.state !== 'stopped');
          const text = costContent(cost);
          changed = text !== lastText;
          lastText = text;
          setSpend(previous =>
            previous.kind === 'read' && JSON.stringify(previous.cost) === JSON.stringify(cost)
              ? previous
              : { kind: 'read', cost, own: cost.sessions.find(session => String(session.id) === subject) },
          );
        } catch {
          if (!signal.aborted) setSpend({ kind: 'unavailable' });
          return readFailed;
        }
        return readOk(changed, false);
      },
    });
    loop.start();
    const stop = listenFor(client, loop);
    return () => {
      stop();
      loop.stop();
    };
  }, [client, subject]);
  return spend;
}
