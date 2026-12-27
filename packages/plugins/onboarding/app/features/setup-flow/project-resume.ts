/**
 * PROJECT SETUP SURVIVES A RELAUNCH (C59 O8-13). The setup flow's last page ("Your first ferret") is a device page: a person
 * who leaves it without answering (closes the tab, loses the connection) must land back on it when the app is opened again,
 * until they press Next (the device ledger holds it) or Skip for now (the device's later list holds it).
 *
 * The one fact that is new is "this device was SHOWN project setup, for this machine". It is kept in the existing device
 * ledger (`../../lib/client-ledger.ts`) as one more step key, `onboarding.project-setup`, so there is no second store: its
 * `daemons` say which machine to resume on. It is written only when the page is truly drawn (never for a machine that already
 * has a project: that page passes over before it draws), so a machine that was never asked is never sent back to it.
 */
import { clientStepKey } from '../../../contract/step-host.ts';
import type { Instant } from '@ferretry/std';
import { type LedgerStorage, readLedger, recordClientStep } from '../../lib/index.ts';
import { readLater } from './client-later.ts';

/** The page that is the flow's last: `<plugin>.<step>`. */
export const PROJECT_SETUP_STEP = 'projects.first-ferret';

/**
 * The start the person pressed on the first-ferret page is kept in this browser's storage, one attempt per machine (its request id, so a repeat starts no second ferret)
 * (projects' `first-ferret-model.ts` owns the key and the format). Skip for now and the end of the run end the draft: it is removed
 * here, without reading it, so a later run on this machine starts with no leftover paths.
 */
export const forgetProjectDraft = (storage: LedgerStorage | undefined, daemon: string): void => {
  try {
    storage?.removeItem?.(`fy.projects.first-ferret.${daemon}`);
  } catch {
    // Storage that refuses leaves the draft where it is.
  }
};

/**
 * The run reached its END: project setup is no longer left unfinished on this device, whichever way the run got there. A
 * mark written by the Connect GitHub page (before the first ferret) must never outlive a run that passed the first ferret
 * over, or the app would reopen setup at every start. Writes nothing when no mark is open for `daemon`.
 */
export function settleProjectSetup(storage: LedgerStorage | undefined, daemon: string, at: Instant): void {
  if (unfinishedProjectSetup(storage) !== daemon) return;
  const [plugin, step] = PROJECT_SETUP_STEP.split('.');
  if (plugin !== undefined && step !== undefined) recordClientStep(storage, plugin, step, daemon, at);
}

/** The ledger entry that says project setup was shown (`onboarding.project-setup`). */
const SHOWN = { plugin: 'onboarding', step: 'project-setup' } as const;

/** Records that project setup was drawn for `daemon` on this device. False when storage refuses. */
export const markProjectSetupShown = (storage: LedgerStorage | undefined, daemon: string, at: Instant): boolean =>
  recordClientStep(storage, SHOWN.plugin, SHOWN.step, daemon, at);

/**
 * The machine whose project setup this device left unfinished, or undefined: it was shown, and was neither answered
 * (Next: on the ledger) nor skipped (Skip for now: on the later list).
 */
export function unfinishedProjectSetup(storage: LedgerStorage | undefined): string | undefined {
  const steps = readLedger(storage).steps;
  const shown = steps[clientStepKey(SHOWN.plugin, SHOWN.step)];
  if (shown === undefined) return undefined;
  if (Object.hasOwn(steps, PROJECT_SETUP_STEP) || readLater(storage).has(PROJECT_SETUP_STEP)) return undefined;
  return shown.daemons.at(-1);
}
