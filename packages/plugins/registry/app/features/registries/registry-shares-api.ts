/**
 * The browser's half of the owner's sharing routes (docs/registry.md § Members, "Owner routes").
 *
 * Every call takes a client and nothing is kept at module scope. Minting needs a fresh passkey for the act
 * `share-registry`; the carrier asks for it on its own when the daemon answers `403 grant_step_up_required`
 * and sends the request again, so nothing here handles one.
 *
 * THE MINT'S ANSWER HOLDS THE CODE AND THE LINK. It is returned to the one caller that asked and goes no
 * further than that caller's component state: this module logs, stores and caches nothing.
 */

import {
  REGISTRY_MEMBERS_PATH,
  REGISTRY_SHARES_PATH,
  type RegistryMemberRegistryRemoved,
  RegistryMemberRegistryRemovedSchema,
  type RegistryMemberKeyRemoved,
  RegistryMemberKeyRemovedSchema,
  type RegistryMemberList,
  RegistryMemberListSchema,
  RegistryMemberRenameRequestSchema,
  type RegistryMemberRevoked,
  RegistryMemberRevokedSchema,
  type RegistryShareIdentitiesRemoved,
  RegistryShareIdentitiesRemovedSchema,
  type RegistryMemberView,
  RegistryMemberViewSchema,
  type RegistryShareList,
  RegistryShareListSchema,
  type RegistryShareMintRequest,
  RegistryShareMintRequestSchema,
  type RegistryShareMintResponse,
  RegistryShareMintResponseSchema,
  type RegistryShareView,
  RegistryShareViewSchema,
} from '../../../contract/wire/index.ts';
import type { RegistryClient } from './registries-api.ts';

const sharePath = (shareId: string): string => `${REGISTRY_SHARES_PATH}/${encodeURIComponent(shareId)}`;

const memberPath = (memberId: string): string => `${REGISTRY_MEMBERS_PATH}/${encodeURIComponent(memberId)}`;

/** Makes one share. The code and link are in the answer and nowhere else, ever. */
export async function mintShare(
  client: RegistryClient,
  request: RegistryShareMintRequest,
): Promise<RegistryShareMintResponse> {
  return await client.request(REGISTRY_SHARES_PATH, RegistryShareMintResponseSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(RegistryShareMintRequestSchema.parse(request)),
  });
}

/** Every live share, then the most recent ended ones. No row carries a code. */
export async function listShares(client: RegistryClient): Promise<RegistryShareList> {
  return await client.request(REGISTRY_SHARES_PATH, RegistryShareListSchema);
}

/** Ends a code now. A person who already joined with it stays. */
export async function endShare(client: RegistryClient, shareId: string): Promise<RegistryShareView> {
  return await client.request(sharePath(shareId), RegistryShareViewSchema, { method: 'DELETE' });
}

/**
 * Removes every identity ONE sharing code made. The machine finds them itself, in the order it admits joins, so a person who
 * joined a moment ago goes too and a join still in flight is refused. Each failure is named; asking again finishes them.
 */
export async function removeCodeIdentities(
  client: RegistryClient,
  shareId: string,
): Promise<RegistryShareIdentitiesRemoved> {
  return await client.request(`${sharePath(shareId)}/members`, RegistryShareIdentitiesRemovedSchema, {
    method: 'DELETE',
  });
}

/** Every person, the registries they may read, and each of their browsers. */
export async function listMembers(client: RegistryClient): Promise<RegistryMemberList> {
  return await client.request(REGISTRY_MEMBERS_PATH, RegistryMemberListSchema);
}

/** Changes a person's user ID. They keep their browsers, passkeys and installs; a taken ID is a 409 `member_exists`. */
export async function renameMember(
  client: RegistryClient,
  memberId: string,
  label: string,
): Promise<RegistryMemberView> {
  return await client.request(memberPath(memberId), RegistryMemberViewSchema, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(RegistryMemberRenameRequestSchema.parse({ label })),
  });
}

/** Removes one browser of a person. Their other browsers keep working. */
export async function removeMemberBrowser(
  client: RegistryClient,
  memberId: string,
  keyId: string,
): Promise<RegistryMemberKeyRemoved> {
  return await client.request(
    `${memberPath(memberId)}/keys/${encodeURIComponent(keyId)}`,
    RegistryMemberKeyRemovedSchema,
    { method: 'DELETE' },
  );
}

/** Takes one registry away from a person. Their other registries stay. */
export async function takeAwayRegistry(
  client: RegistryClient,
  memberId: string,
  registryId: string,
): Promise<RegistryMemberRegistryRemoved> {
  return await client.request(
    `${memberPath(memberId)}/registries/${encodeURIComponent(registryId)}`,
    RegistryMemberRegistryRemovedSchema,
    { method: 'DELETE' },
  );
}

/** Removes a person with every browser, and ends the codes made for them. */
export async function revokeMember(client: RegistryClient, memberId: string): Promise<RegistryMemberRevoked> {
  return await client.request(memberPath(memberId), RegistryMemberRevokedSchema, { method: 'DELETE' });
}
