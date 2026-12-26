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
 * - A setup that went to the ferret with steps the machine had not said are saved (not-saved.ts) is said here too, in one line on
 *   whatever page the person is on (not on that machine's own setup), until it is dismissed or the steps are saved or not needed.
 */

import { type DeviceViewProps, useDevicePaired, useEveryDaemon, useOptionalRouter } from '@ferretry/app';
import { type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { OnboardingEndpoints, sideOf } from '../../contract/index.ts';
import { setupFlowHref } from '../features/setup-flow/flow-href.ts';
import { leaveNotSaved, readNotSaved, subscribeNotSaved } from '../features/setup-flow/not-saved.ts';
import { unfinishedProjectSetup } from '../features/setup-flow/project-resume.ts';
import { browserLedgerStorage } from '../features/setup-flow/use-setup-flow.ts';
import { UnreadNotice, type UnreadBlock } from './unread-notice.tsx';

/** How long a machine counts as just paired after its pairing page handed over to a new document (the passkey offer can take minutes). */
const JUST_PAIRED_MS = 10 * 60 * 1000;

/** How long a machine may stay silent about its steps before the read counts as failed. */
const READ_WAIT_MS = 15_000;

/** A machine with a notice: its setup could not be read, or a late Try again found setup unfinished after the person moved on. */
interface Notice {
  readonly daemon: string;
  readonly kind: 'unread' | 'waiting';
}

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
    // The machines with a notice: their steps could not be read (`unread`), or a Try again found setup unfinished after the person had moved on (`waiting`).
    const [notices, setNotices] = useState<readonly Notice[]>([]);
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
    // WHICH READ COUNTS: every read of a machine takes the next number, and only the latest one is heard. Dismissing a notice, a machine
    // that went away and a machine's own setup page take a number too, so a read that is still out can neither open a page nor bring a notice back.
    const generation = useRef(new Map<string, number>());
    // WHERE THE PERSON IS: the history entry AND the address (a replace keeps the entry but is another page).
    const where = (): string => `${router?.entryKey ?? ''}|${window.location.pathname}${window.location.search}`;
    const whereNow = useRef(where);
    whereNow.current = where;
    const letGo = useCallback((daemon: string): void => {
      generation.current.set(daemon, (generation.current.get(daemon) ?? 0) + 1);
      setTrying(now => (now === daemon ? undefined : now));
      setBlocked(now => (now?.daemon === daemon ? undefined : now));
      setNotices(now =>
        now.some(notice => notice.daemon === daemon) ? now.filter(notice => notice.daemon !== daemon) : now,
      );
    }, []);
    /**
     * Reads one machine's steps (an answer, a wrong shape and no answer in time are all a failed read) and opens its setup if something
     * waits. `from` is the page a Try again was pressed on: a late answer opens setup by itself only if the person is still there.
     */
    const read = useCallback((daemon: string, client: Parameters<typeof endpointsClient>[1], from?: string): void => {
      const mine = (generation.current.get(daemon) ?? 0) + 1;
      generation.current.set(daemon, mine);
      const heard = (): boolean => alive.current && generation.current.get(daemon) === mine;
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
          if (!heard()) return;
          setTrying(now => (now === daemon ? undefined : now));
          setNotices(now => now.filter(notice => notice.daemon !== daemon));
          const waiting = view.steps.filter(step => sideOf(step) === 'daemon' && step.state === 'pending');
          if (view.complete || waiting.length === 0) return;
          // v4 skipped a set-up machine that has no step answers recorded (every step still `pending`).
          if (view.setUp && waiting.length === view.steps.filter(step => sideOf(step) === 'daemon').length) return;
          // A Try again answered late must not pull the person away from what they moved on to: the notice says it and offers the way.
          if (from !== undefined && whereNow.current() !== from) {
            setNotices(now => [...now, { daemon, kind: 'waiting' }]);
            return;
          }
          go.current(setupFlowHref(daemon, { phase: 'daemon', journey: 'add-daemon' }), { replace: true });
        },
        () => {
          // A machine that cannot say what is left opens nothing, and says so: the person is never left guessing.
          if (!heard()) return;
          setTrying(now => (now === daemon ? undefined : now));
          setNotices(now =>
            now.some(notice => notice.daemon === daemon) ? now : [...now, { daemon, kind: 'unread' }],
          );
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
        read(row.daemon, row.client);
      }
    }, [paired, rows, read]);
    // A machine that was removed meanwhile: its notice goes, and nothing opens for it. One that is back or unlocked: the "right now" words go.
    useEffect(() => {
      const known = new Set(paired.map(machine => machine.daemon));
      for (const daemon of new Set([
        ...notices.map(notice => notice.daemon),
        ...(trying === undefined ? [] : [trying]),
      ]))
        if (!known.has(daemon)) letGo(daemon);
      if (blocked !== undefined) {
        const row = rows.find(candidate => candidate.daemon === blocked.daemon);
        if (row?.online && !row.locked) setBlocked(undefined);
      }
    }, [paired, rows, notices, trying, blocked, letGo]);
    // A machine's own setup pages hide its notice, and once setup was read there the notice is cleared.
    const flowOf = onFlow && router?.route.kind === 'screen' ? router.route.daemon : undefined;
    useEffect(() => {
      if (flowOf !== undefined && notices.some(notice => notice.daemon === flowOf)) letGo(flowOf);
    }, [flowOf, notices, letGo]);
    const unsaved = useSyncExternalStore(subscribeNotSaved, readNotSaved);
    const titleOf = (daemon: string): string =>
      paired.find(machine => machine.daemon === daemon)?.title ?? 'this machine';
    const first = notices[0];
    if (first === undefined) {
      const left = [...unsaved].find(
        ([daemon]) => daemon !== flowOf && paired.some(machine => machine.daemon === daemon),
      );
      if (left === undefined) return null;
      const [daemon, steps] = left;
      return (
        <UnreadNotice
          key={`${daemon}:unsaved`}
          machine={titleOf(daemon)}
          kind="unsaved"
          unsaved={[...new Set(steps.values())]}
          onOpen={() => go.current(setupFlowHref(daemon, { phase: 'daemon', journey: 'add-daemon' }))}
          onDismiss={() => leaveNotSaved(daemon, new Map())}
        />
      );
    }
    const name = titleOf(first.daemon);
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
      read(first.daemon, row.client, whereNow.current());
    };
    return (
      <UnreadNotice
        key={`${first.daemon}:${first.kind}`}
        machine={name}
        kind={first.kind}
        trying={trying === first.daemon}
        {...(blocked?.daemon === first.daemon ? { blocked: blocked.why } : {})}
        onRetry={retry}
        // The notice stays until the page has really changed: it clears itself on that machine's own setup page (below).
        onOpen={() => go.current(setupFlowHref(first.daemon, { phase: 'daemon', journey: 'add-daemon' }))}
        onDismiss={() => letGo(first.daemon)}
      />
    );
  };
}
