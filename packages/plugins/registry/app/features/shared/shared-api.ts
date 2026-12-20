/**
 * The browser's half of the member route table (`/v1/shared/*`, docs/relay-protocol.md §14). Every call
 * rides a member session; none of them is a device request. Error bodies are `{ error, code }`, so what
 * went wrong is `DaemonCallError.code`, never a message to be parsed.
 */

import {
  PasskeyOptionsRequestSchema,
  type PasskeyRegistrationOptions,
  PasskeyRegistrationOptionsSchema,
  PasskeyViewSchema,
  type PasskeyView,
  SHARED_PATH,
  type SharedMe,
  SharedMeSchema,
  type SharedRedeemResponse,
  SharedRedeemRequestSchema,
  SharedRedeemResponseSchema,
  type SignedRegistryItemVersions,
  SignedRegistryItemVersionsSchema,
  type SignedRegistryManifest,
  SignedRegistryManifestSchema,
  type SharedRegistryItem,
  SharedRegistryItemSchema,
  type StepUpOptions,
  StepUpOptionsSchema,
  type UnlockGranted,
  UnlockGrantedSchema,
} from '../../../contract/wire/index.ts';
import { z } from 'zod';
import type { MemberClient } from '../../lib/member-client.ts';
import type { AssertionWire, RegistrationWire } from '@ferretry/app';

export type SharedClient = Pick<MemberClient, 'request'>;

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const LeftSchema = z.strictObject({ keyId: z.string().min(1) });

export async function passkeyOptions(client: SharedClient, origin: string): Promise<PasskeyRegistrationOptions> {
  return await client.request(
    `${SHARED_PATH}/passkeys/options`,
    PasskeyRegistrationOptionsSchema,
    post(PasskeyOptionsRequestSchema.parse({ origin })),
  );
}

export async function registerPasskey(client: SharedClient, registration: RegistrationWire): Promise<PasskeyView> {
  return await client.request(`${SHARED_PATH}/passkeys`, PasskeyViewSchema, post(registration));
}

export async function unlockOptions(client: SharedClient, origin: string): Promise<StepUpOptions> {
  return await client.request(
    `${SHARED_PATH}/unlock/options`,
    StepUpOptionsSchema,
    post(PasskeyOptionsRequestSchema.parse({ origin })),
  );
}

export async function unlockMember(client: SharedClient, assertion: AssertionWire): Promise<UnlockGranted> {
  return await client.request(`${SHARED_PATH}/unlock`, UnlockGrantedSchema, post(assertion));
}

export async function readMe(client: SharedClient): Promise<SharedMe> {
  return await client.request(`${SHARED_PATH}/me`, SharedMeSchema);
}

export async function readSharedManifest(client: SharedClient, registryId: string): Promise<SignedRegistryManifest> {
  return await client.request(
    `${SHARED_PATH}/registries/${encodeURIComponent(registryId)}/manifest`,
    SignedRegistryManifestSchema,
  );
}

export async function readSharedItem(
  client: SharedClient,
  registryId: string,
  itemId: string,
  version: number,
): Promise<SharedRegistryItem> {
  return await client.request(
    `${SHARED_PATH}/registries/${encodeURIComponent(registryId)}/items/${encodeURIComponent(itemId)}/${version}`,
    SharedRegistryItemSchema,
  );
}

export async function redeemShare(client: SharedClient, code: string): Promise<SharedRedeemResponse> {
  return await client.request(
    `${SHARED_PATH}/redeem`,
    SharedRedeemResponseSchema,
    post(SharedRedeemRequestSchema.parse({ code })),
  );
}

/** Leaves this publisher. The answer is a `200`; the session closes `4440` right after it. */
export async function leavePublisher(client: SharedClient): Promise<void> {
  await client.request(`${SHARED_PATH}/me/keys/self`, LeftSchema, { method: 'DELETE' });
}

/** The versions of one item the publisher still offers, signed by it. Checked by the caller before it is believed. */
export async function readSharedVersions(
  client: SharedClient,
  registryId: string,
  itemId: string,
): Promise<SignedRegistryItemVersions> {
  return await client.request(
    `${SHARED_PATH}/registries/${encodeURIComponent(registryId)}/items/${encodeURIComponent(itemId)}/versions`,
    SignedRegistryItemVersionsSchema,
  );
}
