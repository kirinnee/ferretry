/**
 * A JUST-PAIRED OR JUST-UNLOCKED MACHINE WITH STEPS TO LOOK AT OPENS ITS STEPS PAGE BY ITSELF: Onboarding's device view
 * (shell contract S3), mounted once at the frame root. Onboarding owns this decision; the shell only mounts the view.
 *
 * - "Just paired" is a machine that joins the paired list while this tab is open, or that was paired in the last ten minutes and is the machine this document opened on:
 *   the pairing page (Access's `/pair`, the Connect page) ends in a document load, so the document this view is mounted in
 *   opens AFTER the machine joined, and its `pairedAt` is what says it is new. The machines paired longer ago were not
 *   paired just now and are never opened (a reload hours later does not send anyone to a steps page).
 * - A machine already paired that this view SAW locked and now sees unlocked was just unlocked (V-B43, E-34): it is read
 *   and decided like a newly paired one, so unfinished setup reopens its rail and a finished one does not.
 * - It reads that machine's steps once, through Onboarding's own client there. Any step not looked at yet (`pending`)
 *   opens the page; a machine with nothing pending, a locked one (nothing may prompt) and a failed read open nothing.
 * - Each machine is decided once. Opening is a navigation, never a write: nothing is answered or recorded. It REPLACES
 *   the entry Access navigated to (v4 went to setup instead of home), so Back never lands on a second one.
 * - As v4 did, a machine that is already set up (the steps answer says `setUp`: it has a runtime) and has no recorded
 *   step answers is skipped. The daemon reads that fact from Runtimes; Runtimes off means `setUp: false`.
 */

import { type DeviceViewProps, useDevicePaired, useEveryDaemon, useOptionalRouter } from '@ferretry/app';
import { useEffect, useRef } from 'react';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { OnboardingEndpoints, sideOf } from '../../contract/index.ts';
import { setupFlowHref } from '../features/setup-flow/flow-href.ts';
import { unfinishedProjectSetup } from '../features/setup-flow/project-resume.ts';
import { browserLedgerStorage } from '../features/setup-flow/use-setup-flow.ts';

/** How long a machine counts as just paired after its pairing page handed over to a new document (the passkey offer can take minutes). */
const JUST_PAIRED_MS = 10 * 60 * 1000;

export function createStepsOpener() {
  return function StepsOpener({ navigate }: DeviceViewProps): null {
    const paired = useDevicePaired().daemons;
    const rows = useEveryDaemon();
    // The machines paired before this view first drew, then the ones it has decided about.
    const router = useOptionalRouter();
    const before = useRef<ReadonlySet<string> | null>(null);
    // A machine paired minutes ago whose HOME is the page this document opened on is the one the pairing page just handed over to.
    const landing = router?.route.kind === 'daemon-home' ? router.route.daemon : undefined;
    before.current ??= new Set(
      paired
        .filter(machine => !(machine.daemon === landing && Date.now() - machine.pairedAt <= JUST_PAIRED_MS))
        .map(machine => machine.daemon),
    );
    const decided = useRef(new Set<string>());
    // The machines this view has seen locked: when one of them opens, it was just unlocked.
    const seenLocked = useRef(new Set<string>());
    const go = useRef(navigate);
    go.current = navigate;
    // PROJECT SETUP LEFT UNFINISHED (C59 O8-13): when the app is OPENED (no entry behind this one) at the home page or at a
    // machine's home, a device that was shown project setup and neither finished nor skipped it returns to the flow, which
    // resumes on that page. Opened from a deep link, it is never taken over. Decided again on each route change until the
    // flow is on screen, because the shell's own opened-app redirect (home -> the machine) may land after this one.
    const resumed = useRef(false);
    const kind = router?.route.kind;
    const onFlow =
      router?.route.kind === 'screen' &&
      router.route.screen.plugin === 'onboarding' &&
      router.route.screen.id === 'flow';
    const launch = router !== null && router.previousPath === undefined;
    useEffect(() => {
      if (resumed.current || !launch) return;
      if (kind !== 'home' && kind !== 'daemon-home') return;
      const daemon = unfinishedProjectSetup(browserLedgerStorage());
      if (daemon === undefined || !paired.some(machine => machine.daemon === daemon)) return;
      // At the home of a machine JUST PAIRED (not any other machine's home) the person is not taken to another machine's setup.
      if (landing !== undefined && landing !== daemon && !(before.current?.has(landing) ?? true)) return;
      go.current(setupFlowHref(daemon, { phase: 'daemon', journey: 'add-daemon' }), { replace: true });
    }, [kind, launch, landing, paired]);
    useEffect(() => {
      if (onFlow) resumed.current = true;
    }, [onFlow]);
    useEffect(() => {
      for (const row of rows) {
        if (row.locked) seenLocked.current.add(row.daemon);
        const fresh = !(before.current?.has(row.daemon) ?? true) || seenLocked.current.has(row.daemon);
        if (!fresh || decided.current.has(row.daemon) || row.locked || !row.online) continue;
        if (!paired.some(machine => machine.daemon === row.daemon)) continue;
        decided.current.add(row.daemon);
        endpointsClient(OnboardingEndpoints, row.client)
          .view()
          .then(
            view => {
              const waiting = view.steps.filter(step => sideOf(step) === 'daemon' && step.state === 'pending');
              if (view.complete || waiting.length === 0) return;
              // v4 skipped a set-up machine that has no step answers recorded (every step still `pending`).
              if (view.setUp && waiting.length === view.steps.filter(step => sideOf(step) === 'daemon').length) return;
              go.current(setupFlowHref(row.daemon, { phase: 'daemon', journey: 'add-daemon' }), { replace: true });
            },
            () => {
              // A machine that cannot say what is left opens nothing: the Setup tab is still the way there.
            },
          );
      }
    }, [paired, rows]);
    return null;
  };
}
