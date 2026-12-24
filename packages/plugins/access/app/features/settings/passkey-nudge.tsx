/**
 * ONE DISMISSIBLE LINE in "Needs you" after pairing (`home.needs`): this device holds no passkey for this machine, and
 * Settings → Security is where to add one (`docs/design/zero-trust.md` B2). "Add" goes there; "Not now" puts it away on
 * this device. It is a line, not a banner: it claims no turn in the shell's banner queue.
 *
 * Read ONCE per machine load, and once more when the computer comes back after a gap if the read failed or is older than the
 * gap (`useComputerBack`), with no timer: a nudge that polled would re-ask the machine for a fact
 * that only changes when somebody acts. It is shown only where the press would work — a machine whose
 * registration window is `closed` offers nothing to do, and a line pointing at a dead end is worse than
 * silence. A failed read shows nothing for the same reason. A dismissal is remembered per machine, in
 * storage that is allowed to throw.
 */

import { NeedLine, staleAfterGap, useComputerBack, useNeeds } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { Fingerprint } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import {
  browserNudgeStorage,
  dismissPasskeyNudge,
  type NudgeStorage,
  passkeyNudgeDismissed,
  registrationMinutesLeft,
} from '../../lib/passkey-panel.ts';
import { otherAppAddress } from '../../lib/machine-address.ts';
import { usePasskeysSkipped } from '../../lib/passkey-skipped.ts';
import { isRefusedRead } from '../../lib/read-refusal.ts';
import { fetchPasskeys } from '../../lib/step-up-client.ts';
import { type DaemonConnection, useDaemonClient } from '../../shell-grants.ts';
import type { PasskeyClientFactory } from './security-settings.tsx';

export interface PasskeyNudgeProps {
  readonly connection: DaemonConnection;
  /** Opens Settings › this machine › Devices & access › Security. */
  readonly onOpenSecurity: () => void;
  readonly createClient?: PasskeyClientFactory;
  /** Test seam: whether this machine is a test instance that asks no passkey (its own health answer otherwise). Then the line is never drawn. */
  readonly passkeysSkipped?: boolean;
  readonly storage?: () => NudgeStorage | undefined;
  /** Test seam: the clock the minutes left are counted against. */
  readonly now?: () => number;
  /** Test seam; production reads the page's own origin. */
  readonly origin?: () => string;
}

export function PasskeyNudge(props: PasskeyNudgeProps) {
  // A TEST MACHINE HAS NO PASSKEY to nudge toward, and reads nothing from the machine to find out.
  const machineSkips = usePasskeysSkipped(props.connection.daemonId);
  return (props.passkeysSkipped ?? machineSkips) ? <NoPasskeyNeed /> : <PasskeyNudgeLine {...props} />;
}

/** A machine that asks no passkey has nothing to nudge toward: the page is told so, not left waiting. */
function NoPasskeyNeed() {
  useNeeds('access.unlock', 0);
  return null;
}

function PasskeyNudgeLine({
  connection,
  onOpenSecurity,
  createClient: injectedClient,
  storage = browserNudgeStorage,
  now = Date.now,
  origin = () => window.location.origin,
}: PasskeyNudgeProps) {
  const routedClient = useDaemonClient();
  const createClient = injectedClient ?? routedClient;
  const [dismissed, setDismissed] = useState(() => passkeyNudgeDismissed(storage(), connection.daemonId));
  const [wanted, setWanted] = useState(false);
  /** The one read: pending, answered, refused (this device may not read it: none) or failed (could not check). */
  const [checked, setChecked] = useState<'pending' | 'answered' | 'refused' | 'failed'>('pending');
  // When the open window closes, as the machine said it; the minutes left are counted when the line is drawn.
  const [closesAt, setClosesAt] = useState<string | undefined>(undefined);
  /** When the last read that answered did, and how to read again: the computer coming back asks for it (never a timer). */
  const lastOkAt = useRef<number | undefined>(undefined);
  const readAgain = useRef<() => void>(() => undefined);
  useComputerBack(before => {
    if (staleAfterGap(lastOkAt.current, before)) readAgain.current();
  });

  const page = origin();
  useEffect(() => {
    let current = true;
    setWanted(false);
    setChecked('pending');
    setClosesAt(undefined);
    const already = passkeyNudgeDismissed(storage(), connection.daemonId);
    setDismissed(already);
    lastOkAt.current = undefined;
    readAgain.current = () => undefined;
    if (already) return;
    const run = (): void => {
      void createClient(connection)
        .then(async client => await fetchPasskeys(client, 'quiet'))
        .then(view => {
          if (!current) return;
          lastOkAt.current = Date.now();
          // At another address than the machine's the press could not work, so there is nothing to nudge toward here.
          setWanted(
            view.passkeys.length === 0 && view.registration !== 'closed' && otherAppAddress(view, page) === undefined,
          );
          setClosesAt(view.registration === 'closed' ? undefined : view.registrationClosesAt);
          setChecked('answered');
        })
        // A machine that refuses this device is a nudge that stays quiet; one that cannot answer is "could not check".
        .catch(cause => {
          if (!current) return;
          if (isRefusedRead(cause)) lastOkAt.current = Date.now();
          setChecked(isRefusedRead(cause) ? 'refused' : 'failed');
        });
    };
    readAgain.current = run;
    run();
    return () => {
      current = false;
    };
  }, [connection, createClient, page, storage]);

  // Never a number before the one read has answered; a dismissal or a refused read is none; a failed read is "could not check".
  useNeeds(
    'access.unlock',
    dismissed ? 0 : checked === 'pending' ? undefined : checked === 'failed' ? { failed: 'passkeys' } : wanted ? 1 : 0,
  );
  if (!wanted || dismissed) return null;
  const left = registrationMinutesLeft(closesAt, now());
  return (
    <NeedLine
      icon={<Fingerprint size={17} />}
      title={<span data-passkey-nudge={String(connection.daemonId)}>Add a passkey for this device</span>}
      tone="accent"
      why={`It unlocks this computer when you open it from somewhere else.${left === null ? '' : ` The window to add one has ${left}.`}`}
    >
      <Button data-passkey-nudge-open="" onClick={onOpenSecurity}>
        Add
      </Button>
      <Button
        data-passkey-nudge-dismiss=""
        onClick={() => {
          dismissPasskeyNudge(storage(), connection.daemonId);
          setDismissed(true);
        }}
        variant="quiet"
      >
        Not now
      </Button>
    </NeedLine>
  );
}
