/**
 * THE `access.passkey` ONBOARDING STEP (side: client): "Add a passkey on this device", drawn through the setup flow's
 * `StepHost`, with two explicit buttons for the answer (never a selection: a radio fires on arrow keys). The buttons are the
 * footer's (O3): "Add a passkey" is a button in the page, the footer's Next is dark until a passkey is added, and the way past is the
 * frame's own *Skip for now*, which records the page as left for later (the page registers no quiet action of its own, so the frame
 * draws that one); the body draws only words.
 *
 * The page decides whether to show, never the shell: it reads this machine's passkeys once and
 *   - skips as `already-set` when this device already holds a passkey for the machine,
 *   - skips as `not-needed` when there is nothing it could do (no machine in scope, no browser support, no first-passkey
 *     window open, or a read that failed or never answered),
 *   - otherwise lifts the loading cover (`ready`) and offers "Add a passkey", beside the frame's *Skip for now*.
 * Pressing "Add a passkey" runs the existing `addPasskeyCeremony` (the window, who may register and the ceremony are
 * unchanged); the page holds the footer while the browser asks (`busy`) and records the answer (`done`) only when a
 * passkey was really added. Skipping is the shell's (`Skip for now` records it as left for later, so the end page says it was left and links to Settings, and never ticks a passkey nobody added); a passkey can always be added later in Settings › Security while the window is open. No credential, key or challenge is kept in state or drawn; failures
 * show the same sentence the inline offer shows.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@ferretry/app/ui';

import { type CredentialsPort, type DeadlineSchedule, MACHINE_READ_DEADLINE_MS, withDeadline } from '@ferretry/app';
import type { StepHost } from '@ferretry/kernel/contract';
import type { PasskeysView } from '../../../contract/index.ts';
import { holdInlinePasskeyOffer } from '../../lib/inline-passkey-offer.ts';
import { usePasskeysSkipped } from '../../lib/passkey-skipped.ts';
import { passkeyFailureSentence, registrationMinutesLeft, webAuthnSupported } from '../../lib/passkey-panel.ts';
import { addPasskeyCeremony, browserCredentials } from '../../lib/step-up-ceremony.ts';
import { fetchPasskeys, type StepUpClient } from '../../lib/step-up-client.ts';
import type { DaemonConnection } from '../../shell-grants.ts';
import { firstWindowOpen, type FirstPasskeyClientFactory } from '../pairing/first-passkey-offer.tsx';
import { UnlockAfterAdd } from '../pairing/unlock-after-add.tsx';

export interface PasskeyStepProps {
  /** Set only when the setup flow draws the page as a step; absent, the page draws nothing. */
  readonly step: StepHost | undefined;
  /** The machine in scope; absent, there is nothing to add a passkey to and the page skips. */
  readonly connection: DaemonConnection | undefined;
  readonly createClient: FirstPasskeyClientFactory;
  /** Test seam: whether this is a test build that asks no passkey (the compiled fact otherwise). Then the step skips. */
  readonly passkeysSkipped?: boolean;
  /** Test seam; production uses the browser's own credential container. */
  readonly credentials?: () => CredentialsPort;
  /** Test seam; production reads the page's own origin at the moment of the press. */
  readonly origin?: () => string;
  /** Test seam; production asks the browser. */
  readonly supported?: () => boolean;
  /** Test seam: the clock the minutes left are counted against. */
  readonly now?: () => number;
  /** How long the read of the machine's view may take before the page skips; the app's machine deadline. */
  readonly deadlineMs?: number;
  /** Test seam: the timer that deadline runs on. */
  readonly schedule?: DeadlineSchedule;
}

type Offer = { readonly client: StepUpClient; readonly view: PasskeysView };

export function PasskeyStep({
  step,
  connection,
  createClient,
  credentials = browserCredentials,
  origin = () => window.location.origin,
  supported = webAuthnSupported,
  now = Date.now,
  deadlineMs = MACHINE_READ_DEADLINE_MS,
  schedule,
  passkeysSkipped: skippedOverride,
}: PasskeyStepProps) {
  const machineSkips = usePasskeysSkipped(connection?.daemonId);
  const skipped = skippedOverride ?? machineSkips;
  const [offer, setOffer] = useState<Offer | null>(null);
  const [adding, setAdding] = useState(false);
  // Read synchronously, so two presses inside one event turn cannot both start the ceremony.
  const running = useRef(false);
  const [added, setAdded] = useState(false);
  // After "Passkey added", an unlock may be the next step on this same card; the machine stays held until it is done.
  const [unlockPending, setUnlockPending] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);

  const canRun = supported();
  useEffect(() => {
    if (step === undefined) return;
    // A TEST BUILD HAS NO PASSKEY: the step is never offered, and the machine is not asked about one.
    if (skipped || connection === undefined || !canRun) {
      step.skip('not-needed');
      return;
    }
    let current = true;
    void withDeadline(
      createClient(connection).then(async client => ({ client, view: await fetchPasskeys(client) })),
      deadlineMs,
      schedule,
    )
      .then(({ client, view }) => {
        if (!current) return;
        if (view.passkeys.length > 0) step.skip('already-set');
        else if (!firstWindowOpen(view)) step.skip('not-needed');
        else {
          setOffer({ client, view });
          step.ready();
        }
      })
      // A machine that cannot answer is a page that stays quiet, never one that blocks the flow.
      .catch(() => {
        if (current) step.skip('not-needed');
      });
    return () => {
      current = false;
    };
  }, [canRun, connection, createClient, deadlineMs, schedule, skipped, step]);

  // While the buttons show, this machine's own prompts hold back: the same offer must not pop up over them, unasked.
  const holdsMachine = offer !== null && connection !== undefined && !(added && !unlockPending);
  const daemonId = connection?.daemonId;
  useEffect(
    () => (holdsMachine && daemonId !== undefined ? holdInlinePasskeyOffer(daemonId) : undefined),
    [holdsMachine, daemonId],
  );

  const add = useCallback(
    async (held: Offer) => {
      if (step === undefined) return;
      const here = origin();
      setFailure(null);
      step.busy('Waiting for your device…');
      try {
        await addPasskeyCeremony(credentials(), held.client, here, supported(), daemonId);
      } catch (reason) {
        step.busy(null);
        setFailure(passkeyFailureSentence(reason, here));
        running.current = false;
        setAdding(false);
        return;
      }
      step.busy(null);
      setAdded(true);
      step.done();
    },
    [credentials, daemonId, origin, step, supported],
  );

  // Two explicit buttons, never a selection: a radio fires on Arrow/Home/End, and moving through choices must not
  // start WebAuthn or leave the page. Once "add" runs or is done, a second press would race it, so it is ignored.
  const addNow = () => {
    if (offer === null || step === undefined || added || running.current) return;
    running.current = true;
    setAdding(true);
    void add(offer);
  };

  // The answer is the footer's: the page hands it over, and takes it back once a passkey is added (Next then moves on).
  const press = useRef({ addNow });
  press.current = { addNow };
  const offering = step !== undefined && offer !== null && !added;
  useEffect(() => {
    if (!offering) return undefined;
    // The bottom button only goes on: it is not lit until a passkey is added (the page has its own button for that).
    step.act?.({ label: 'Next', disabled: true, onClick: () => undefined });
    return () => step.act?.(null);
  }, [offering, step]);

  if (step === undefined || offer === null) return null;
  const left = registrationMinutesLeft(offer.view.registrationClosesAt, now());
  return (
    <div data-passkey-step="" className="flex min-w-0 flex-col gap-4">
      {added ? null : (
        <p className="m-0 text-ui leading-base text-fg">
          {`Confirm changes on this machine with your fingerprint, face or device PIN${left === null ? '' : ` — ${left}`}.`}
        </p>
      )}
      {added ? null : (
        <p className="m-0 text-ui leading-base text-muted">
          You can add one later in Settings › Security while the window is open.
        </p>
      )}
      {added ? null : (
        <div className="flex min-w-0 flex-col gap-2">
          <div>
            <Button
              type="button"
              variant="primary"
              busy={adding}
              busyLabel="Waiting for your device…"
              onClick={() => press.current.addNow()}
              data-passkey-add=""
            >
              Add a passkey
            </Button>
          </div>
          <p className="m-0 text-meta leading-base text-muted" data-passkey-missing="">
            Add a passkey to go on, or skip for now.
          </p>
        </div>
      )}
      {added ? (
        <div data-passkey-step-added="">
          <UnlockAfterAdd
            connection={connection}
            onNeeded={needed => setUnlockPending(needed)}
            onUnlocked={() => setUnlockPending(false)}
          />
        </div>
      ) : null}
      {failure === null ? null : (
        <p role="alert" data-passkey-step-failure="" className="m-0 text-ui leading-base text-err">
          {failure}
        </p>
      )}
    </div>
  );
}
