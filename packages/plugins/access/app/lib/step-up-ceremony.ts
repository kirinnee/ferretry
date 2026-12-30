/**
 * The step-up ceremony for one machine, and what a person is told when it does not work.
 *
 * Options from the daemon, the passkey sheet, the daemon's verdict — in that order, with the app's own
 * origin as the relying party. Every failure becomes ONE plain sentence; a raw `NotAllowedError` or an
 * HTTP status is never what a person reads.
 */

import { type StepUpAct, type StepUpRefusal, stepUpRefusalCode } from '@ferretry/core-gate/contract';
import { KERNEL_REFUSALS } from '@ferretry/kernel/contract';
import { HOSTED_APP_ORIGIN, servedAddressWords, type PasskeyView } from '../../contract/index.ts';
import { type DaemonConnection, FyHttpError } from '../shell-grants.ts';
import {
  assertPasskey,
  type CredentialsPort,
  createPasskey,
  PasskeyCeremonyError,
  passkeySentence,
  UPDATE_DAEMON_COMMAND,
} from '@ferretry/app';
import { passkeyWindowCommand, stillClosedSentence } from './passkey-panel.ts';
import {
  fetchPasskeys,
  minuteConfirm,
  passkeyRegistrationOptions,
  registerPasskey,
  reportPasskeyFailure,
  type StepUpClient,
  stepUpOptions,
  submitStepUp,
  submitUnlock,
  unlockOptions,
} from './step-up-client.ts';
import { PasskeyCeremonies, type StepUpSubject } from './step-up-gate.ts';

const browserCeremonies = new PasskeyCeremonies();
/**
 * When THIS page last saw a passkey pass on each machine (the page's own clock, only a hint of whether to ask for the minute's yes).
 * The minute's yes is asked only after a passkey this page itself saw, and within the longest time the setting allows
 * (an hour): a slow answer must never put the passkey sheet later than the press, because Safari may then refuse the sheet.
 */
const passkeySeenAt = new Map<string, number>();
const LONGEST_MINUTE_MS = 60 * 60_000;
const seenPasskey = (daemonId: string, now: number): boolean => {
  const at = passkeySeenAt.get(daemonId);
  return at !== undefined && now >= at && now - at < LONGEST_MINUTE_MS;
};
// Registration has one challenge slot per device: reserve before asking options, through submit.
const registrations = new PasskeyCeremonies();

export interface StepUpCeremonyDependencies {
  readonly client: (daemon: DaemonConnection) => Promise<StepUpClient>;
  readonly credentials: CredentialsPort;
  /** This copy of the app's origin — the relying party a passkey answers for. */
  readonly origin: string;
}

export const stepUpCeremony =
  (deps: StepUpCeremonyDependencies) =>
  async (daemon: DaemonConnection, act?: StepUpAct, subject?: StepUpSubject, signal?: AbortSignal): Promise<void> => {
    const client = await deps.client(daemon);
    // The gate aborts this when every request waiting for it has gone: it ends at the next step, and the browser's own sheet with it.
    signal?.throwIfAborted();
    // THE MINUTE: this ceremony runs only after the person pressed the dialog that shows the act and what it is bound to, so inside
    // the minute of a recent passkey that press is the yes and no passkey sheet is raised. The daemon decides (refused outside the
    // minute, and for every act that always asks), and a refusal falls through to the passkey below.
    if (
      act !== undefined &&
      subject !== undefined &&
      seenPasskey(daemon.daemonId, Date.now()) &&
      (await minuteConfirm(client, deps.origin, act, subject, signal).then(
        () => true,
        () => false,
      ))
    )
      return;
    // A device with no passkey yet adds its first one here, in the same press, then confirms with it. The daemon
    // decides whether that is allowed (only inside an open window): a refusal is the sentence shown, never a bypass.
    const options = await stepUpOptions(client, deps.origin, act, subject).catch(async (reason: unknown) => {
      if (!refusalWith(reason, 'no-passkey')) throw reason;
      await addPasskeyCeremony(deps.credentials, client, deps.origin, undefined, daemon.daemonId, signal);
      return await stepUpOptions(client, deps.origin, act, subject);
    });
    signal?.throwIfAborted();
    const assertion = await browserResult(
      client,
      'step-up',
      () => assertPasskey(deps.credentials, options, undefined, signal),
      daemon.daemonId,
      signal,
    );
    // The yes may arrive in the very moment the last asker left: then it is NOT posted (the post itself also takes the signal, so an
    // abort between this line and the send stops it too). A post already sent is a proof the machine holds; nothing here can undo it.
    signal?.throwIfAborted();
    await submitStepUp(client, assertion, signal);
    passkeySeenAt.set(daemon.daemonId, Date.now());
  };

/**
 * The same ceremony for the confirmation that opens the app: its own two routes, no rotation, no step-up.
 *
 * A DEVICE WITH NO PASSKEY YET ADDS ITS FIRST ONE, THEN UNLOCKS WITH IT. Inside its first-passkey window
 * (ten minutes from pairing, or one the owner reopened) that is the whole way in, and telling it to "add
 * one from a device that already has access" sent a person away from the one thing they could do. Once
 * the window has closed the registration is refused, and that refusal is the sentence they are shown.
 */
export const unlockCeremony =
  (deps: StepUpCeremonyDependencies) =>
  async (daemon: DaemonConnection): Promise<void> => {
    const client = await deps.client(daemon);
    const options = await unlockOptions(client, deps.origin).catch(async (reason: unknown) => {
      // The machine holds no passkey for this copy of the app: add the first one, then ask again.
      if (!refusalWith(reason, 'no-passkey')) throw reason;
      await addPasskeyCeremony(deps.credentials, client, deps.origin, undefined, daemon.daemonId);
      return await unlockOptions(client, deps.origin);
    });
    const assertion = await browserResult(
      client,
      'unlock',
      () => assertPasskey(deps.credentials, options),
      daemon.daemonId,
    );
    await submitUnlock(client, assertion);
    passkeySeenAt.set(daemon.daemonId, Date.now());
  };

/** Whether this device can only get in by adding its first passkey — which its window lets it do now. */
export const firstPasskeyOffer =
  (client: (daemon: DaemonConnection) => Promise<StepUpClient>) =>
  async (daemon: DaemonConnection): Promise<boolean> => {
    const view = await fetchPasskeys(await client(daemon));
    return view.passkeys.length === 0 && (view.registration === 'first-window' || view.registration === 'reopened');
  };

/**
 * The exact command the owner runs at the machine, when this device has NO passkey and NO window to add one — the
 * only state a person cannot get out of on their own. Anything else (a passkey held, a window open, a read that
 * failed) answers nothing, and the prompt keeps its ordinary words.
 *
 * Nothing here opens or widens a window: it only reads this device's own view and prints a line for the owner.
 */
export const ownerCommandOffer =
  (client: (daemon: DaemonConnection) => Promise<StepUpClient>) =>
  async (daemon: DaemonConnection): Promise<string | undefined> => {
    const view = await fetchPasskeys(await client(daemon));
    if (view.passkeys.length > 0 || view.registration !== 'closed') return undefined;
    return passkeyWindowCommand({
      ...(view.deviceName === undefined ? {} : { name: view.deviceName }),
      id: daemon.deviceId,
      ...(view.clientName === undefined ? {} : { clientName: view.clientName }),
    });
  };

/**
 * Add a passkey in ONE ceremony. A device that already holds a passkey must first answer the options'
 * `confirm` with it (an assertion), then create the new one; the registration carries that assertion so
 * the daemon can bind the two. A first passkey carries no `confirm` and so asks for no assertion.
 * A dismissed assertion ends the ceremony before any creation prompt appears.
 */
export async function addPasskeyCeremony(
  credentials: CredentialsPort,
  client: StepUpClient,
  origin: string,
  supported?: boolean,
  daemonId?: string,
  /**
   * The caller's: when it aborts, the browser's sheets end and nothing more is begun. A passkey the browser has ALREADY made is always
   * registered: the post that follows it takes no signal, so the machine never lacks a passkey the browser holds.
   */
  signal?: AbortSignal,
): Promise<PasskeyView> {
  return await registrations.run(daemonId ?? 'unscoped-passkey', async () => {
    signal?.throwIfAborted();
    const options = await passkeyRegistrationOptions(client, origin);
    const confirm = options.confirm;
    const confirmation =
      confirm === undefined
        ? undefined
        : await browserResult(
            client,
            'register',
            () => assertPasskey(credentials, confirm, supported, signal),
            daemonId,
            signal,
          );
    signal?.throwIfAborted();
    const registration = await browserResult(
      client,
      'register',
      () => createPasskey(credentials, options, supported, signal),
      daemonId,
      signal,
    );
    return await registerPasskey(client, { ...registration, ...(confirmation === undefined ? {} : { confirmation }) });
  });
}

const refusalWith = (reason: unknown, refusal: StepUpRefusal): boolean =>
  reason instanceof FyHttpError && reason.code === stepUpRefusalCode(refusal);

/**
 * A browser with no passkey in front of a machine of ANOTHER BUILD: the app may ask that machine for an unlock (`frozen-routes.ts`), not
 * for a new passkey. So nothing on this page can go on, and the computer itself is the way.
 */
export const NO_PASSKEY_ON_ANOTHER_BUILD = `This browser has no passkey for this computer, and can get one only when both have the same version. Run ${UPDATE_DAEMON_COMMAND} in a terminal on the computer, then reload this page.`;

/** The one sentence for a failed ceremony. */
export const describeStepUpFailure =
  (origin: string) =>
  (reason: unknown, hints: { readonly ownerCommand?: string } = {}): string => {
    // With the owner's command already on screen, a closed window is answered by that command, not by a placeholder.
    if (
      hints.ownerCommand !== undefined &&
      (refusalWith(reason, 'no-passkey') || refusalWith(reason, 'registration-closed'))
    )
      return stillClosedSentence(hints.ownerCommand);
    if (reason instanceof PasskeyCeremonyError) return passkeySentence(reason.kind, origin, reason.browser);
    if (refusalWith(reason, 'no-passkey') || refusalWith(reason, 'registration-closed'))
      return passkeySentence('no-passkey', origin);
    if (reason instanceof FyHttpError && reason.code === KERNEL_REFUSALS.pluginPaused.code)
      return NO_PASSKEY_ON_ANOTHER_BUILD;
    if (refusalWith(reason, 'origin-not-allowed'))
      return `This machine serves only the hosted copy of the app, at ${servedAddressWords()}, and this one is at ${origin}. Open Ferretry at ${HOSTED_APP_ORIGIN}.`;
    if (refusalWith(reason, 'not-verified')) return 'That passkey confirmation did not check out. Try again.';
    return reason instanceof Error ? reason.message : 'The passkey confirmation did not finish. Try again.';
  };

/**
 * The browser's own credential container, bound at the call so `navigator.credentials` keeps its
 * receiver — a WebIDL method called with the wrong `this` throws before any prompt appears.
 */
export const browserCredentials = (): CredentialsPort => ({
  create: options => navigator.credentials.create(options),
  get: options => navigator.credentials.get(options),
});

async function browserResult<T>(
  client: StepUpClient,
  ceremony: 'register' | 'step-up' | 'unlock',
  run: () => Promise<T>,
  daemonId?: string,
  /** The caller left: the sheet that ended with it is no failure of the browser's, and nothing is reported. */
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await browserCeremonies.run(daemonId ?? 'unscoped-passkey', run);
  } catch (reason) {
    if (reason instanceof PasskeyCeremonyError && signal?.aborted !== true)
      reportPasskeyFailure(client, { ceremony, reason: reason.kind });
    throw reason;
  }
}
