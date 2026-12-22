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
 * - A machine whose steps cannot be READ (an error, an answer of the wrong shape, no answer in time) opens nothing too, but it is
 *   said out loud: one quiet line, "could not read this machine's setup", with Try again. It never claims the machine is set up or
 *   is not, because it does not know; nothing blocks, so a machine that is set up is still just open.
 */

import { type DeviceViewProps, useDevicePaired, useEveryDaemon, useOptionalRouter } from '@ferretry/app';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { OnboardingEndpoints, sideOf } from '../../contract/index.ts';
import { setupFlowHref } from '../features/setup-flow/flow-href.ts';
import { unfinishedProjectSetup } from '../features/setup-flow/project-resume.ts';
import { browserLedgerStorage } from '../features/setup-flow/use-setup-flow.ts';
import { UnreadNotice, type UnreadBlock } from './unread-notice.tsx';

/** How long a machine counts as just paired after its pairing page handed over to a new document (the passkey offer can take minutes). */
const JUST_PAIRED_MS = 10 * 60 * 1000;

/** How long a machine may stay silent about its steps before the read counts as failed. */
const READ_WAIT_MS = 15_000;

/** What the opener may be handed (a test shortens the wait). */
export interface StepsOpenerDeps {
  readonly readWaitMs?: number;
}

export function createStepsOpener(deps: StepsOpenerDeps = {}) {
  const readWaitMs = deps.readWaitMs ?? READ_WAIT_MS;
  return function StepsOpener({ navigate }: DeviceViewProps): ReactNode {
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
    // The machines whose steps could not be read (and the name to say), until a Try again reads them or the person lets go.
    const [unread, setUnread] = useState<readonly { readonly daemon: string; readonly name: string }[]>([]);
    // The machine a Try again is reading now (one read at a time: a second press does nothing), and why one could not start.
    const [trying, setTrying] = useState<string | undefined>(undefined);
    const [blocked, setBlocked] = useState<{ readonly daemon: string; readonly why: UnreadBlock } | undefined>(
      undefined,
    );
    const alive = useRef(true);
    useEffect(() => {
      alive.current = true;
      return () => {
        alive.current = false;
      };
    }, []);
    /** Reads one machine's steps (an answer, a wrong shape and no answer in time are all a failed read) and opens its setup if something waits. */
    const read = useCallback((daemon: string, name: string, client: Parameters<typeof endpointsClient>[1]): void => {
      const settled = (): void => {
        if (alive.current) setTrying(now => (now === daemon ? undefined : now));
      };
      const answer = new Promise<
        Awaited<ReturnType<ReturnType<typeof endpointsClient<typeof OnboardingEndpoints>>['view']>>
      >((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no answer')), readWaitMs);
        endpointsClient(OnboardingEndpoints, client)
          .view()
          .then(
            view => {
              clearTimeout(timer);
              resolve(view);
            },
            (error: unknown) => {
              clearTimeout(timer);
              reject(error);
            },
          );
      });
      answer.then(
        view => {
          settled();
          if (!alive.current) return;
          setUnread(now => now.filter(entry => entry.daemon !== daemon));
          const waiting = view.steps.filter(step => sideOf(step) === 'daemon' && step.state === 'pending');
          if (view.complete || waiting.length === 0) return;
          // v4 skipped a set-up machine that has no step answers recorded (every step still `pending`).
          if (view.setUp && waiting.length === view.steps.filter(step => sideOf(step) === 'daemon').length) return;
          go.current(setupFlowHref(daemon, { phase: 'daemon', journey: 'add-daemon' }), { replace: true });
        },
        () => {
          // A machine that cannot say what is left opens nothing, and says so: the person is never left guessing.
          settled();
          if (!alive.current) return;
          setUnread(now => (now.some(entry => entry.daemon === daemon) ? now : [...now, { daemon, name }]));
        },
      );
    }, []);
    useEffect(() => {
      for (const row of rows) {
        if (row.locked) seenLocked.current.add(row.daemon);
        const fresh = !(before.current?.has(row.daemon) ?? true) || seenLocked.current.has(row.daemon);
        if (!fresh || decided.current.has(row.daemon) || row.locked || !row.online) continue;
        if (!paired.some(machine => machine.daemon === row.daemon)) continue;
        decided.current.add(row.daemon);
        read(row.daemon, paired.find(machine => machine.daemon === row.daemon)?.title ?? 'this machine', row.client);
      }
    }, [paired, rows, read]);
    const first = unread[0];
    if (first === undefined) return null;
    const retry = (): void => {
      if (trying !== undefined) return;
      const row = rows.find(candidate => candidate.daemon === first.daemon);
      // A machine that cannot be reached now is said so in the line, never a press that does nothing.
      if (row === undefined || row.locked || !row.online) {
        setBlocked({ daemon: first.daemon, why: row?.locked === true ? 'locked' : 'offline' });
        return;
      }
      setBlocked(undefined);
      setTrying(first.daemon);
      read(first.daemon, first.name, row.client);
    };
    return (
      <UnreadNotice
        machine={first.name}
        trying={trying === first.daemon}
        {...(blocked?.daemon === first.daemon ? { blocked: blocked.why } : {})}
        onRetry={retry}
        onDismiss={() => setUnread(now => now.filter(entry => entry.daemon !== first.daemon))}
      />
    );
  };
}
