/**
 * WHAT HAPPENS AFTER A PAIRING, ON A PAGE THAT MOVES ON BY ITSELF (the daemon-less `/pair` page).
 *
 * THERE IS NO "CONNECTED" PAGE (onboarding O4): the success is a toast on the page that follows ({@link PairedToast}). What
 * is left here is the one real question a pairing can still ask: the first passkey's offer ({@link FirstPasskeyOffer}).
 * The page waits for the machine's answer. With nothing to offer (window closed, a passkey held, no browser support, a read
 * that failed, or no way to reach the machine) it moves on at once and draws nothing but the short "checking" page; with
 * the offer showing it stays until the person presses a button that moves on ("Not now", or "Continue" once the passkey is
 * added), so it never leaves a button the person could still press.
 */
import { StepPageFrame, useRequestsWait } from '@ferretry/app';
import { useCallback, useEffect, useRef, useState } from 'react';

import { usePasskeysSkipped } from '../../lib/passkey-skipped.ts';
import type { DaemonConnection } from '../../shell-grants.ts';
import {
  FirstPasskeyOffer,
  type FirstPasskeyClientFactory,
  type FirstPasskeyOfferProps,
  type FirstPasskeyOutcome,
} from './first-passkey-offer.tsx';

export interface PairedNextProps {
  /** The machine just paired with; absent, there is nothing to ask it and the page moves on. */
  readonly connection: DaemonConnection | undefined;
  /** How the offer reaches that machine; absent, there is no offer and the page moves on. */
  readonly createClient: FirstPasskeyClientFactory | undefined;
  /** The offer's test seams (credentials, origin, browser support, clock). */
  readonly offer?: Pick<
    FirstPasskeyOfferProps,
    'credentials' | 'origin' | 'supported' | 'now' | 'deadlineMs' | 'schedule'
  >;
  /** Moves on (the host's navigation). Called at most once. */
  readonly onContinue: () => void;
  /** Test seam: whether this machine is a test instance that asks no passkey (its own health answer otherwise). Then nothing is offered. */
  readonly passkeysSkipped?: boolean;
}

const TITLES = { checking: 'Add a passkey', offered: 'Add a passkey', added: 'Passkey added' } as const;

export function PairedNext({
  connection,
  createClient,
  offer,
  onContinue,
  passkeysSkipped: skippedOverride,
}: PairedNextProps) {
  const machineSkips = usePasskeysSkipped(connection?.daemonId);
  const skipped = skippedOverride ?? machineSkips;
  const [phase, setPhase] = useState<'checking' | 'offered' | 'added'>('checking');
  // An unlock is the next step on the card: it is the one way on, and "Continue" stands back from it (a quiet answer, not a second primary).
  const [unlockNext, setUnlockNext] = useState(false);
  // Called once, whatever the number of renders or effect runs: a second navigation would be a second history entry.
  const next = useRef(onContinue);
  next.current = onContinue;
  const moved = useRef(false);
  const move = useCallback(() => {
    if (moved.current) return;
    moved.current = true;
    next.current();
  }, []);
  // A TEST MACHINE HAS NO PASSKEY: the "Add a passkey / Not now" screen is never drawn, the page moves on at once.
  const offerable = !skipped && connection !== undefined && createClient !== undefined;
  useEffect(() => {
    if (!offerable) move();
  }, [offerable, move]);
  useRequestsWait(offerable);
  const settled = useCallback(
    (outcome: FirstPasskeyOutcome) => {
      if (outcome === 'none') move();
      else setPhase(outcome);
    },
    [move],
  );
  // Nothing to offer: no page at all, the effect above has already moved on.
  if (!offerable) return null;
  // "Not now" is drawn from the first moment, while the machine is still being asked: a machine that is slow to answer
  // must never leave the person on this page with no way on.
  const added = phase === 'added';
  return (
    <StepPageFrame
      title={TITLES[phase]}
      pose={phase === 'checking' ? 'think' : phase === 'added' ? 'cheer' : 'sit'}
      {...(phase === 'checking' ? { line: 'Checking whether this computer can keep a passkey for you…' } : {})}
      next={{ label: 'Continue', hidden: !added || unlockNext, onClick: move }}
      {...(added
        ? unlockNext
          ? { quiet: { label: 'Continue', onClick: move } }
          : {}
        : { quiet: { label: 'Not now', onClick: move } })}
    >
      <FirstPasskeyOffer
        {...offer}
        connection={connection}
        createClient={createClient}
        onSettled={settled}
        onUnlockPending={setUnlockNext}
      />
    </StepPageFrame>
  );
}
