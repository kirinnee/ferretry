import { z } from 'zod';
/**
 * The browser's half of the passkey routes (`docs/design/zero-trust.md` B2).
 *
 * Every call takes a client rather than building one: a passkey belongs to ONE machine, and one browser
 * can be paired to several. Nothing here is cached and nothing is logged — a challenge is single-use,
 * but there is still no reason for one to sit in a log.
 *
 * The app's own origin is sent with each options request because it IS the relying party: the daemon
 * checks it against the origins it serves and answers with the matching relying-party id, so a copy of
 * the app at another origin is told plainly that it needs its own passkey.
 */

import { type StepUpAct, UnlockGrantedSchema } from '@ferretry/core-gate/contract';
import {
  type PasskeyFailureReport,
  type PasskeyRegistration,
  type PasskeyRegistrationOptions,
  PasskeyRegistrationOptionsSchema,
  type PasskeysView,
  PasskeysViewReadSchema,
  type PasskeyView,
  PasskeyViewSchema,
  type StepUpAssertion,
  type StepUpGranted,
  StepUpGrantedSchema,
  type StepUpOptions,
  StepUpOptionsSchema,
} from '../../contract/index.ts';
import type { IFyApiClient, UnlockGranted } from '../shell-grants.ts';
import type { StepUpSubject } from './step-up-gate.ts';

/** The only client capability this surface uses. */
export type StepUpClient = Pick<IFyApiClient, 'request'>;

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** What this device holds, and whether it may add a passkey right now. */
export async function fetchPasskeys(client: StepUpClient, read?: 'quiet'): Promise<PasskeysView> {
  // `quiet`: a page reading on its own (the passkey nudge mounting) asks nobody for a step-up; the refusal is its answer.
  return await client.request('/v1/passkeys', PasskeysViewReadSchema, {
    method: 'GET',
    ...(read === 'quiet' ? { quiet: true } : {}),
  });
}

export async function passkeyRegistrationOptions(
  client: StepUpClient,
  origin: string,
): Promise<PasskeyRegistrationOptions> {
  return await client.request('/v1/passkeys/options', PasskeyRegistrationOptionsSchema, json({ origin }));
}

export async function registerPasskey(client: StepUpClient, registration: PasskeyRegistration): Promise<PasskeyView> {
  return await client.request('/v1/passkeys', PasskeyViewSchema, json(registration));
}

export async function stepUpOptions(
  client: StepUpClient,
  origin: string,
  act?: StepUpAct,
  subject?: StepUpSubject,
): Promise<StepUpOptions> {
  return await client.request(
    '/v1/step-up/options',
    StepUpOptionsSchema,
    json({ origin, ...(act === undefined ? {} : { act }), ...(subject === undefined ? {} : { subject }) }),
  );
}

/**
 * THE MINUTE'S YES (point 170): inside the minute of a recent passkey, the person's plain yes to an act bound to one staged
 * subject buys the same bound proof a passkey would. Asked quietly (a refusal is its answer, never a prompt): it is refused
 * outside the minute and for an act that always asks, and the passkey is then asked as before.
 */
export async function minuteConfirm(
  client: StepUpClient,
  origin: string,
  act: StepUpAct,
  subject: StepUpSubject,
  signal?: AbortSignal,
): Promise<StepUpGranted> {
  return await client.request('/v1/step-up/minute', StepUpGrantedSchema, {
    ...json({ origin, act, subject }),
    quiet: true,
    ...(signal === undefined ? {} : { signal }),
  });
}

/** The assertion, posted. With a signal that aborts first, nothing is posted: a proof nobody waits for is never made. */
export async function submitStepUp(
  client: StepUpClient,
  assertion: StepUpAssertion,
  signal?: AbortSignal,
): Promise<StepUpGranted> {
  return await client.request('/v1/step-up', StepUpGrantedSchema, {
    ...json(assertion),
    ...(signal === undefined ? {} : { signal }),
  });
}

/** Options for the passkey confirmation that opens the app (`unlockOnOpen`): same shape as a step-up's. */
export async function unlockOptions(client: StepUpClient, origin: string): Promise<StepUpOptions> {
  return await client.request('/v1/unlock/options', StepUpOptionsSchema, json({ origin }));
}

/** Submits that confirmation. It is never a step-up: the acts that need one still ask for their own. */
export async function submitUnlock(client: StepUpClient, assertion: StepUpAssertion): Promise<UnlockGranted> {
  return await client.request('/v1/unlock', UnlockGrantedSchema, json(assertion));
}

/** Best effort, bounded, and classifications only: reporting can neither confirm nor hide a failure. */
export function reportPasskeyFailure(client: StepUpClient, report: PasskeyFailureReport): void {
  void client
    .request('/v1/passkeys/failure', z.strictObject({}), { ...json(report), signal: AbortSignal.timeout(2_000) })
    .catch(() => undefined);
}
