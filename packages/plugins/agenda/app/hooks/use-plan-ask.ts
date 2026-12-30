/** What the page of a plan's item knows of the text its yes is for: what the tab shows, whether the yes can be pressed, and the newer version. */

import { useCallback, useEffect, useState } from 'react';
import type { SpecSeen } from '../../contract/slots.ts';
import { type NextPlan, findNextPlan } from '../lib/next-plan.ts';
import { newerThan, type PlanAsk, planAskOf, planCanBeApproved, type PlanShown, planShown } from '../lib/plan-ask.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';

/** How long the Board's view may take to name its text before a plan's item shows its own copy: a yes never waits for a page that does not come. */
const PANEL_WAIT_MS = 6_000;
/** The newer item is raised right after the old one closes: it is looked for again a few times, then the person is told plainly. */
const LOOK_AGAIN_MS = [0, 1_500, 4_000, 10_000] as const;

export interface PlanOnPage {
  readonly plan: PlanAsk;
  readonly shown: PlanShown;
  readonly onSeen: (seen: SpecSeen | null) => void;
  /** Told whether the item's own copy stands on the page whole AND was seen (its first line and its end), and the way to what was not seen. */
  readonly onCopy: (whole: boolean, look?: () => void) => void;
  /** The way to the first line of the item's own copy, there while the yes waits for sight of it; the held yes says "See the request" and goes there. */
  readonly look: (() => void) | undefined;
  readonly canApprove: boolean;
  /** The text the yes is for can be read nowhere on this page. */
  readonly unseen: boolean;
  /** This version is over: a newer one stands. `version` when it is known; `next` once its item is found; `looked` when none was. */
  readonly newer: { readonly version?: number; readonly next?: NextPlan; readonly looked: boolean } | undefined;
}

const START: PlanShown = { by: 'panel', seen: undefined };

export function usePlanAsk(
  runtime: AgendaRuntime,
  id: string,
  ask:
    | {
        readonly raiser?: string | undefined;
        readonly raiseKey?: string | undefined;
        readonly closeReason?: string | undefined;
      }
    | undefined,
  /** Whether the item holds the text itself. */
  hasCopy: boolean,
  /** Whether a panel draws the document on this machine; without one the item's own copy is what is read. */
  panel: boolean,
  /** The waits, for a test. */
  waits: { readonly panel: number; readonly look: readonly number[] } = { panel: PANEL_WAIT_MS, look: LOOK_AGAIN_MS },
): PlanOnPage | undefined {
  const plan = planAskOf(ask);
  const key = plan === undefined ? undefined : `${id}:${plan.kind}:${plan.task}:${String(plan.version)}`;
  const [held, setHeld] = useState<{ readonly key: string | undefined; readonly shown: PlanShown }>({
    key,
    shown: START,
  });
  const mine = held.key === key ? held.shown : START;
  const shown: PlanShown = panel ? mine : { by: 'copy' };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the plan
  const onSeen = useCallback(
    (seen: SpecSeen | null) => {
      if (plan !== undefined)
        setHeld(last => ({ key, shown: planShown(plan, last.key === key ? last.shown : START, seen) }));
    },
    [key],
  );
  const [copied, setCopied] = useState<string | undefined>();
  const [leads, setLeads] = useState<{ readonly key: string | undefined; readonly look: () => void } | undefined>();
  const onCopy = useCallback(
    (whole: boolean, look?: () => void) => {
      setCopied(whole ? key : undefined);
      setLeads(look === undefined || whole ? undefined : { key, look });
    },
    [key],
  );
  const silent =
    panel && plan !== undefined && plan.kind !== 'design' && shown.by === 'panel' && shown.seen === undefined;
  useEffect(() => {
    if (!silent) return undefined;
    const timer = setTimeout(() => onSeen(null), waits.panel);
    return () => clearTimeout(timer);
  }, [silent, onSeen, waits.panel]);

  const version = plan === undefined ? undefined : newerThan(plan, shown);
  const over = plan !== undefined && (version !== undefined || ask?.closeReason === 'superseded');
  const [found, setFound] = useState<{
    readonly key: string | undefined;
    readonly next?: NextPlan;
    readonly looked: boolean;
  }>({
    key,
    looked: false,
  });
  const { client } = runtime;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the plan
  useEffect(() => {
    if (!over || plan === undefined) return undefined;
    let live = true;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const look = (at: number): void => {
      const wait = waits.look[at];
      if (wait === undefined) {
        setFound({ key, looked: true });
        return;
      }
      const timer = setTimeout(() => {
        timers.delete(timer);
        findNextPlan(client, plan)
          .catch(() => undefined)
          .then(next => {
            if (!live) return;
            if (next === undefined) look(at + 1);
            else setFound({ key, next, looked: true });
          });
      }, wait);
      timers.add(timer);
    };
    look(0);
    return () => {
      live = false;
      for (const timer of timers) clearTimeout(timer);
    };
  }, [over, key, client]);
  if (plan === undefined) return undefined;
  const known: { readonly next?: NextPlan; readonly looked: boolean } = found.key === key ? found : { looked: false };
  const stands = known.next?.version ?? version;
  return {
    plan,
    shown,
    onSeen,
    onCopy,
    look: leads?.key === key ? leads.look : undefined,
    canApprove: planCanBeApproved(plan, shown, hasCopy && copied === key),
    // Nothing was drawn and nothing will be: the page says so, or a button would be off with no reason beside it.
    unseen: shown.by === 'copy' && !hasCopy,
    newer: over
      ? {
          ...(stands === undefined ? {} : { version: stands }),
          ...(known.next === undefined ? {} : { next: known.next }),
          looked: known.looked,
        }
      : undefined,
  };
}
