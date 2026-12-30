/**
 * `ferret.toolbar:budget-stop`: beside a ferret a budget stopped, why — which login and limit, how much was spent and when the
 * hold ends, in the zone of THIS device (docs/budgets.md). Beside it the Warden's chip says who stopped it ("Stopped by a spend
 * limit") and Ferrets' own Resume button stays: while the login is held Resume is refused, and this is the reason; once it is
 * not held the "until" part is gone and Resume simply works.
 *
 * It reads two things its own plugin owns or may read: the ferret's cause record and Usage's `GET /v1/usage/budgets`. A ferret
 * nobody stopped by a budget, a read that is refused, and Usage being off are all the same: nothing drawn, never an error.
 */
import { restGate, viewerZoneName } from '@ferretry/app';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { useEffect, useState } from 'react';
import { type BudgetStopWords, budgetStopOf, budgetStopWords, readBudgets } from '../lib/budget-stop-model.ts';
import { browserClock, type UsageClient } from '../shell.ts';

const CAUSES_ROUTE = 'GET /v1/ferrets/:ferretId/causes' as const;
const BUDGETS_ROUTE = 'GET /v1/usage/budgets' as const;

/** How often the sentence is read again: a hold lifts at the reset, and a person may raise a limit. */
const BUDGET_STOP_POLL_MS = 15_000;

const documentHidden = (): boolean => typeof document !== 'undefined' && document.hidden;

/** One read: the words for this ferret's budget stop, or `null` for nothing to say. */
async function readBudgetStop(client: UsageClient, ferret: string, zone: string): Promise<BudgetStopWords | null> {
  const stop = budgetStopOf(await client.call(CAUSES_ROUTE, { params: { ferretId: ferret } }));
  if (stop === undefined) return null;
  const view = readBudgets(await client.call(BUDGETS_ROUTE));
  return view === undefined ? null : budgetStopWords(stop, view, zone);
}

export function BudgetStopPanel({
  client,
  subject,
  zone,
  every = browserClock.every,
  isHidden = documentHidden,
}: {
  readonly client: UsageClient;
  readonly subject?: string | undefined;
  /** The zone the end is worded in: this device's own unless a test names one. */
  readonly zone?: string;
  readonly every?: (run: () => void, ms: number) => () => void;
  readonly isHidden?: () => boolean;
}) {
  const ferret = subject ?? '';
  const where = zone ?? viewerZoneName();
  const [held, setHeld] = useState<{ readonly ferret: string; readonly words: BudgetStopWords | null } | null>(null);
  useEffect(() => {
    if (ferret === '') return;
    let live = true;
    const rest = restGate(client.feed);
    /** A sentence on show may end with the clock (the hold lifts), which no event says: it keeps the short beat. */
    let shown = false;
    const read = (): void => {
      if (isHidden()) return;
      readBudgetStop(client, ferret, where).then(
        words => {
          shown = words !== null;
          rest.answered(true);
          if (live) setHeld({ ferret, words });
        },
        // A refused or failed read is no sentence: this is a reason beside a button, not a place for an error.
        () => {
          rest.answered(false);
          if (live) setHeld({ ferret, words: null });
        },
      );
    };
    read();
    const stop = every(() => {
      if (shown || rest.due()) read();
    }, BUDGET_STOP_POLL_MS);
    const stirred = (): void => {
      rest.stir();
      read();
    };
    const cancel = client.subscribe?.(FerretsChanged, change => {
      if (change.ferret === ferret) stirred();
    });
    const recovered = client.feed?.subscribeLive(on => {
      if (on) stirred();
    });
    return () => {
      live = false;
      stop();
      cancel?.();
      recovered?.();
    };
  }, [client, ferret, where, every, isHidden]);
  const words = held !== null && held.ferret === ferret ? held.words : null;
  if (words === null) return null;
  return (
    <span
      className="fy-budget-stop min-w-0 max-w-full break-words text-[length:var(--text-sm)] text-muted"
      data-budget-stop={words.state}
    >
      {words.text}
    </span>
  );
}
