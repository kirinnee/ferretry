/**
 * ONE WAIT, SAID IN WORDS (B5-19 §2). Nothing for 300 ms, then a loader that stays for its minimum (the shared gate,
 * `useHeldLoading`), then, as the wait goes on, how long it has been (5 s) and that it is still going (30 s).
 * A copy of the machine rail's rules, kept local: Projects does not depend on Onboarding.
 */
import { Loading, type LoadingGate, useHeldLoading } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { STILL_WORKING, waitNotice } from './wait-rules.ts';

export interface StepWaitProps {
  readonly active: boolean;
  /** What is happening, in words ("Looking for repos…"). */
  readonly label: string;
  /** A real count or phase to show under it ("312 folders checked · 3 repos found"). */
  readonly detail?: ReactNode;
  /** Tests' clock and tick; the screen uses the real ones. */
  readonly now?: () => number;
  readonly tickMs?: number;
  readonly gate?: LoadingGate;
}

/** Milliseconds waited so far while `active`, moved on every `tickMs`. */
export function useWaited(active: boolean, now: () => number = Date.now, tickMs = 1000): number {
  const [waited, setWaited] = useState(0);
  useEffect(() => {
    if (!active) {
      setWaited(0);
      return undefined;
    }
    const began = now();
    const timer = setInterval(() => setWaited(now() - began), tickMs);
    return () => clearInterval(timer);
  }, [active, now, tickMs]);
  return waited;
}

export function StepWait({ active, label, detail, now, tickMs, gate }: StepWaitProps) {
  const shown = useHeldLoading(active, gate);
  const notice = waitNotice(useWaited(active, now, tickMs));
  if (!shown) return null;
  return (
    <div className="grid justify-items-center gap-xs" data-step-wait="">
      <Loading kind="page" compact label={label} />
      {detail === undefined ? null : (
        <p className="m-0 text-meta text-muted" data-step-wait-detail="">
          {detail}
        </p>
      )}
      {notice.seconds === undefined ? null : (
        <p className="m-0 text-meta text-muted" data-step-wait-elapsed="">
          {notice.seconds} s
        </p>
      )}
      {notice.stillWorking ? (
        <p className="m-0 text-meta text-muted" data-step-wait-still="">
          {STILL_WORKING}
        </p>
      ) : null}
    </div>
  );
}
