/**
 * The browser's half of the pairing routes.
 *
 * Every call takes a client rather than building one, and nothing here is cached at module scope. A
 * pairing code and a device list belong to ONE MACHINE, and one browser can be paired to several, so a
 * code minted for daemon A must never be shown under daemon B — the same rule the grant and secret
 * surfaces are written to, for the same reason.
 *
 * ## THE CODE IS RETURNED AND THEN FORGOTTEN
 *
 * `mintPairingCode` hands its answer straight back to the caller. There is no field for it here, no
 * memo, and no storage of any kind, so there is nowhere for a live credential to outlive the call that
 * produced it. Nothing in this module logs, and that is deliberate: a `console.debug` of a response on
 * this route would put a working pairing code in the browser's console for anybody who opens it later.
 *
 * ## REVOCATION IS ADDRESSED BY ID, NEVER BY CODE
 *
 * A pairing id is a non-secret handle the mint answers with precisely so a revoke can be a URL. The code
 * itself never enters a path or a query, because a URL reaches every access log in the path and a code in
 * a log outlives its two minutes.
 */

import {
  type PairAskRights,
  type PairAsksView,
  PairAsksViewSchema,
  type DeviceForm,
  type DeviceGrantsPatch,
  DeviceGrantsPatchSchema,
  type DeviceUnlockPatch,
  DeviceUnlockPatchSchema,
  type PairedDevicesView,
  PairedDevicesViewSchema,
  type PairingCodeMintResponse,
  PairingCodeMintResponseSchema,
  type PairingCodeStatusResponse,
  PairingCodeStatusResponseSchema,
  type PairingId,
} from '../../../contract/index.ts';
import { z } from 'zod';
import type { IFyApiClient } from '../../shell-pairing.ts';

/** The only client capability this surface uses. */
export type PairingClient = Pick<IFyApiClient, 'request'>;

export const PAIRING_CODE_PATH = '/v1/pair/code';
export const PAIRED_DEVICES_PATH = '/v1/pair/devices';

/**
 * Mints a code for this daemon, for a device of the form the minter chose.
 *
 * THE MINTER SAYS WHAT THE DEVICE IS (owner ruling 2026-12-17): the machine cannot tell a phone from a laptop and what
 * the redeeming device says about itself is untrusted, so the form travels in the mint and the daemon holds it with the
 * code. The redeeming device still names ITSELF. The request schema is strict, so a field invented here is refused.
 */
export async function mintPairingCode(
  client: PairingClient,
  form: DeviceForm,
  /** What the person chose on the screen of a ferret's ask: the rights, and the ask the code is made for (`docs/pairing.md`). */
  forAsk?: { readonly grants: PairAskRights; readonly ask?: string },
): Promise<PairingCodeMintResponse> {
  return await client.request(PAIRING_CODE_PATH, PairingCodeMintResponseSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(
      forAsk === undefined
        ? { form }
        : { form, grants: forAsk.grants, ...(forAsk.ask === undefined ? {} : { ask: forAsk.ask }) },
    ),
  });
}

export const PAIR_ASKS_PATH = '/v1/pair/asks';

/** The asks of ferrets that wait for a device to be added: names and words, never a code. */
export async function readPairAsks(client: PairingClient): Promise<PairAsksView> {
  return await client.request(PAIR_ASKS_PATH, PairAsksViewSchema, { quiet: true });
}

/** The person's no to one ask. The yes is the mint above, which names the ask. */
export async function refusePairAsk(client: PairingClient, id: string): Promise<void> {
  await client.request(`${PAIR_ASKS_PATH}/answer`, z.looseObject({}), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, answer: 'no' }),
  });
}

/** Ends a minted code before its window closes. Answers with the code's fate, never with the code. */
export async function revokePairingCode(
  client: PairingClient,
  pairingId: PairingId,
): Promise<PairingCodeStatusResponse> {
  return await client.request(
    `${PAIRING_CODE_PATH}/${encodeURIComponent(pairingId)}`,
    PairingCodeStatusResponseSchema,
    {
      method: 'DELETE',
    },
  );
}

/**
 * Reads who may reach this daemon, and the two facts the panel needs before it offers anything.
 *
 * ONE READ, NOT A PROBE PER CONTROL. The view carries whether this request arrived on the host and which
 * grant is the caller's own, so the panel can explain itself before somebody presses a button — which is
 * the entire requirement. A UI that discovers its limits by watching calls fail has nothing to say until
 * after the click.
 *
 * `read`: `'pressed'` (or `true`) when the person asked — a Try again — so a step-up may be asked for; `'quiet'` when
 * the page reads on its own, so a step-up the machine wants is the answer and no prompt opens (the new-device notice
 * above every page: it popped "Confirm it's you" at a device that had pressed nothing, before it had any passkey).
 */
export async function readPairedDevices(
  client: PairingClient,
  read: boolean | 'pressed' | 'quiet' = false,
): Promise<PairedDevicesView> {
  const init = read === true || read === 'pressed' ? { pressed: true } : read === 'quiet' ? { quiet: true } : undefined;
  return await client.request(PAIRED_DEVICES_PATH, PairedDevicesViewSchema, init);
}

/**
 * Takes one device's access away and answers with the remaining list.
 *
 * The daemon returns the whole list rather than a bare acknowledgement, so a screen never has to guess
 * at the new state — guessing is how a revoked device stays on screen, or a surviving one vanishes.
 */
export async function revokePairedDevice(client: PairingClient, deviceId: string): Promise<PairedDevicesView> {
  return await client.request(`${PAIRED_DEVICES_PATH}/${encodeURIComponent(deviceId)}`, PairedDevicesViewSchema, {
    method: 'DELETE',
  });
}

/** A failure, as the two things a screen has to tell apart: what to say, and whether it was a decision. */
export interface PairingFailure {
  readonly message: string;
  /** The daemon's error code when it gave one — `grant_*` for the operator's decision. */
  readonly code?: string;
}

/**
 * Reads a thrown failure without assuming which layer threw it.
 *
 * The client's own error type carries a `code`; a transport failure and a schema failure carry only a
 * message. Both reach this surface, and the code is read STRUCTURALLY rather than by instance check so a
 * transport wrapper that preserves the field is not silently downgraded to "unknown error".
 */
export function pairingFailure(cause: unknown): PairingFailure {
  const message = cause instanceof Error ? cause.message : String(cause);
  const code = (cause as { readonly code?: unknown } | null)?.code;
  return typeof code === 'string' ? { message, code } : { message };
}

/**
 * Changes what ONE device may do and answers with the whole device list.
 *
 * The patch is PARTIAL by contract, for the reason the daemon-wide patch is: a stale tab restating axes
 * it never looked at must not revert a decision made elsewhere. A step-up is the carrier's business — it
 * asks for the passkey on `grant_step_up_required` and resends once — so nothing here carries a credential.
 */
export async function changeDeviceGrants(
  client: PairingClient,
  deviceId: string,
  patch: DeviceGrantsPatch,
): Promise<PairedDevicesView> {
  return await client.request(
    `${PAIRED_DEVICES_PATH}/${encodeURIComponent(deviceId)}/grants`,
    PairedDevicesViewSchema,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(DeviceGrantsPatchSchema.parse(patch)),
    },
  );
}

/**
 * Changes ONE device's unlock (and, if named, its form) and answers with the whole device list.
 *
 * Turning the unlock ON is free. Turning it OFF is a loosening: the daemon answers `widen-step-up-required` and the
 * carrier asks for the passkey and sends it again, so nothing here carries a credential (owner ruling 2026-12-17).
 */
export async function changeDeviceUnlock(
  client: PairingClient,
  deviceId: string,
  patch: DeviceUnlockPatch,
): Promise<PairedDevicesView> {
  return await client.request(
    `${PAIRED_DEVICES_PATH}/${encodeURIComponent(deviceId)}/unlock`,
    PairedDevicesViewSchema,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(DeviceUnlockPatchSchema.parse(patch)),
    },
  );
}
