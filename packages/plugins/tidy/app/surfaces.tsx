import { useCallback, useEffect, useRef, useState } from 'react';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { type ScratchPlanView, TidyEndpoints } from '../contract/index.ts';
import { CHANGED_NOTE, type ConfirmRow, confirmRows, leftAfter, planKey } from './tidy-model.ts';
import { TidyView, type TidyReport } from './view.tsx';

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Settings › Tidy: reads the plan once; "Clear now" ASKS first (what goes, by name), and "Delete" reads the plan again and
 * deletes only when it is the very list that was shown (a sweep that ignores the automatic switch). The daemon's sweep takes
 * no list, so this comparison is the page's own guard; the milliseconds between it and the daemon's own re-plan are a
 * declared gap (the call naming the shown ferrets is a contract piece of its own).
 */
export function tidySettings(client: PluginClient) {
  const api = endpointsClient(TidyEndpoints, client);
  return function TidySettings() {
    const [plan, setPlan] = useState<readonly ScratchPlanView[] | undefined>(undefined);
    const [error, setError] = useState<string | undefined>(undefined);
    const [sweeping, setSweeping] = useState(false);
    const [last, setLast] = useState<TidyReport | undefined>(undefined);
    const [notice, setNotice] = useState<string | undefined>(undefined);
    // The rows the person is looking at in the ask, and the key of the plan they came from.
    const [asking, setAsking] = useState<{ readonly rows: readonly ConfirmRow[]; readonly key: string } | undefined>(
      undefined,
    );
    const busy = useRef(false);
    // Which ask is open (a number per ask) and whether its sweep has been SENT: Keep and Escape cancel until then, never after.
    const open = useRef(0);
    const sent = useRef(false);

    const read = useCallback(async (): Promise<readonly ScratchPlanView[] | undefined> => {
      try {
        const next = await api.scratchPlan();
        setPlan(next);
        setError(undefined);
        return next;
      } catch (cause) {
        setError(messageOf(cause));
        return undefined;
      }
    }, []);
    useEffect(() => void read(), [read]);

    const ask = useCallback(() => {
      if (plan === undefined) return;
      setNotice(undefined);
      setLast(undefined);
      open.current += 1;
      sent.current = false;
      setAsking({ rows: confirmRows(plan), key: planKey(plan) });
    }, [plan]);

    const keep = useCallback(() => {
      // Once the sweep is sent nothing here can take it back: the dialog stays, saying it is deleting.
      if (sent.current) return;
      open.current += 1; // the ask is no longer the open one: a delete still reading the list stops before it sweeps
      setSweeping(false); // nothing is being cleared any more: the button says so at once
      setAsking(undefined);
    }, []);

    const del = useCallback(async () => {
      if (asking === undefined || busy.current) return;
      busy.current = true;
      setSweeping(true);
      const mine = open.current;
      try {
        const again = await api.scratchPlan();
        // Keep or Escape during that read cancelled this ask: sweep nothing.
        if (open.current !== mine) return;
        if (planKey(again) !== asking.key) {
          // Not the list that was shown: delete nothing, show the new one.
          setPlan(again);
          setNotice(CHANGED_NOTE);
          setAsking(undefined);
          return;
        }
        sent.current = true;
        const sweep = await api.sweep({ body: { force: true } });
        setAsking(undefined);
        const after = await read();
        setLast({ sweep, left: after === undefined ? undefined : leftAfter(asking.rows, after) });
      } catch (cause) {
        setAsking(undefined);
        // A sweep that was lost may still have gone through: show what is there now, never the list from before.
        if (sent.current) await read();
        setError(messageOf(cause));
      } finally {
        busy.current = false;
        sent.current = false;
        setSweeping(false);
      }
    }, [asking, read]);

    return (
      <TidyView
        plan={plan}
        error={error}
        sweeping={sweeping}
        last={last}
        notice={notice}
        asking={asking?.rows}
        onAsk={ask}
        onKeep={keep}
        onDelete={() => void del()}
      />
    );
  };
}
