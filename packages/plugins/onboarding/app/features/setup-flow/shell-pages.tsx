/**
 * THE TWO PAGES ONBOARDING DRAWS ITSELF (the other plugins' pages are theirs): "Name this machine" (a daemon step) and
 * "Appearance" (a client step). The name page is the shell's own piece, reused whole so Settings and the first run never
 * disagree about naming a machine; the Appearance page is this plugin's own (`appearance-page.tsx`).
 */
import { type NameDecision, NameThisMachine } from '@ferretry/app';
import type { StepHost } from '@ferretry/kernel/contract';
import { type ReactNode, useCallback } from 'react';

/** What the name step's decision means to the flow: asking shows the page, an already-named machine skips it, an answer moves on. */
export function routeNameDecision(step: StepHost, decision: NameDecision): void {
  if (decision === 'asking') step.ready();
  else if (decision === 'named') step.skip('already-set');
  else if (decision === 'unread') {
    // What could not be read is not set: the save says so, and the step is left for later instead of being called found.
    step.commit(() => Promise.reject(new Error('This machine did not say whether it has a name.')));
    step.ready();
  } else {
    step.done();
    step.next();
  }
}

/** The machine's name. A machine that already has one of the owner's skips the page; saving or skipping moves on. */
export function NamePage({
  daemon,
  step,
}: {
  readonly daemon: string;
  readonly step: StepHost | undefined;
}): ReactNode {
  const decided = useCallback(
    (decision: NameDecision): void => (step === undefined ? undefined : routeNameDecision(step, decision)),
    [step],
  );
  // The flow's own page title is "Name this machine", so the form draws no second one. A save in flight holds the footer: Next, Back and Later wait, so the page cannot be left under it.
  const working = useCallback((busy: boolean): void => step?.busy(busy ? 'Saving the name…' : null), [step]);
  // The flow's footer carries the answers (Next saves the name, Later leaves it): the form draws no Not now / Save of its own.
  const commit = useCallback((save: (() => Promise<void>) | null): void => step?.commit(save), [step]);
  return (
    <NameThisMachine
      daemon={daemon}
      onDecided={decided}
      onBusy={working}
      heading={false}
      {...(step === undefined ? {} : { commit })}
    />
  );
}
