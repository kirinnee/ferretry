/**
 * ONE DISMISSIBLE LINE after pairing: this device holds no passkey for this machine, and Settings →
 * Security is where to add one (`docs/design/zero-trust.md` B2).
 *
 * Read ONCE per machine load, with no timer: a nudge that polled would re-ask the machine for a fact
 * that only changes when somebody acts. It is shown only where the press would work — a machine whose
 * registration window is `closed` offers nothing to do, and a line pointing at a dead end is worse than
 * silence. A failed read shows nothing for the same reason. A dismissal is remembered per machine, in
 * storage that is allowed to throw.
 */

import { useBanner } from '@ferretry/app';
import { Fingerprint, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import {
  browserNudgeStorage,
  dismissPasskeyNudge,
  type NudgeStorage,
  passkeyNudgeDismissed,
  registrationMinutesLeft,
} from '../../lib/passkey-panel.ts';
import { otherAppAddress } from '../../lib/machine-address.ts';
import { usePasskeysSkipped } from '../../lib/passkey-skipped.ts';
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
  return (props.passkeysSkipped ?? machineSkips) ? null : <PasskeyNudgeLine {...props} />;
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
  // When the open window closes, as the machine said it; the minutes left are counted when the line is drawn.
  const [closesAt, setClosesAt] = useState<string | undefined>(undefined);

  const page = origin();
  useEffect(() => {
    let current = true;
    setWanted(false);
    setClosesAt(undefined);
    const already = passkeyNudgeDismissed(storage(), connection.daemonId);
    setDismissed(already);
    if (already) return;
    void createClient(connection)
      .then(async client => await fetchPasskeys(client, 'quiet'))
      .then(view => {
        if (!current) return;
        // At another address than the machine's the press could not work, so there is nothing to nudge toward here.
        setWanted(
          view.passkeys.length === 0 && view.registration !== 'closed' && otherAppAddress(view, page) === undefined,
        );
        setClosesAt(view.registration === 'closed' ? undefined : view.registrationClosesAt);
      })
      // A machine that cannot answer, or answers something else, is a nudge that stays quiet.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [connection, createClient, page, storage]);

  // One banner at a time (`@ferretry/app` banner queue): the nudge waits while a more important one is up.
  const { turn } = useBanner(String(connection.daemonId), 'passkey', wanted && !dismissed);
  if (!wanted || dismissed || !turn) return null;
  const left = registrationMinutesLeft(closesAt, now());
  return (
    <div
      role="status"
      data-passkey-nudge={String(connection.daemonId)}
      className="mx-auto mt-2 flex w-full max-w-[1320px] min-w-0 items-center gap-2 rounded-control border border-border-strong bg-surface-2 px-3 py-1"
    >
      <Fingerprint size={16} className="shrink-0 text-accent" aria-hidden="true" />
      <p className="m-0 min-w-0 flex-1 text-cell leading-base text-fg">
        This device has no passkey for this machine yet{left === null ? '' : ` — the window to add one has ${left}`}.{' '}
        <button
          type="button"
          data-passkey-nudge-open=""
          onClick={onOpenSecurity}
          className="min-h-[44px] bg-transparent p-0 text-left font-semibold text-accent underline"
        >
          Add a passkey
        </button>
      </p>
      <button
        type="button"
        aria-label="Dismiss this reminder"
        data-passkey-nudge-dismiss=""
        onClick={() => {
          dismissPasskeyNudge(storage(), connection.daemonId);
          setDismissed(true);
        }}
        className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-control text-muted hover:bg-surface hover:text-fg"
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
