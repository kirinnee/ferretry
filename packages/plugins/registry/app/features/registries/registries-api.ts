/**
 * The browser's half of the registry routes this machine serves (docs/registry.md, "The publisher
 * side"). Every call takes a client and nothing is cached at module scope: a registry belongs to a
 * MACHINE and one browser is paired with several.
 *
 * Writes that need a passkey ask for it through the carrier on their own (`403 grant_step_up_required`
 * is turned into the app's one prompt and the request is sent again), so nothing here handles one.
 */

import {
  type AddRegistryItemRequest,
  AddRegistryItemRequestSchema,
  type RegistryItemPreview,
  type RegistryItemPreviewRequest,
  RegistryItemPreviewRequestSchema,
  type RegistryChanges,
  RegistryChangesSchema,
  REGISTRY_ITEMS_PATH,
  RegistryItemPreviewSchema,
  CreateRegistryRequestSchema,
  DeletedRegistrySchema,
  type ExportRegistryRequest,
  ExportRegistryRequestSchema,
  MakeCurrentRequestSchema,
  type OwnedRegistry,
  type OwnedRegistryList,
  OwnedRegistryListSchema,
  OwnedRegistrySchema,
  type OwnedSharedItem,
  OwnedSharedItemSchema,
  type OwnedSharedItemList,
  OwnedSharedItemListSchema,
  PublishRegistryVersionRequestSchema,
  type PublishedRegistryItem,
  PublishedRegistryItemSchema,
  type PublishedSharedItem,
  PublishedSharedItemSchema,
  QUICK_ADD_PATH,
  QUICK_ADD_UNDO_PATH,
  type QuickAddAnswer,
  QuickAddAnswerSchema,
  type QuickAddRequest,
  QuickAddRequestSchema,
  type QuickAddUndone,
  QuickAddUndoneSchema,
  QuickAddUndoRequestSchema,
  type RetiredVersion,
  RetireVersionRequestSchema,
  RetiredVersionSchema,
  SHARED_REGISTRIES_PATH,
  type SharedRegistryFile,
  SharedRegistryFileSchema,
  type UpdateRegistryRequest,
  UpdateRegistryRequestSchema,
  type WithdrawnRegistryItem,
  WithdrawnRegistryItemSchema,
} from '../../../contract/wire/index.ts';
import type { ReadPress } from '@ferretry/app/ui';
import type { DaemonConnection } from '../../lib/machine.ts';
import type { RegistryClient } from '../../lib/registry-client.ts';

/** The only client capability the registry surfaces use. */
export type { RegistryClient };

const jsonBody = (body: unknown): RequestInit => ({
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const registryPath = (registryId: string): string => `${SHARED_REGISTRIES_PATH}/${encodeURIComponent(registryId)}`;

/**
 * Every registry on this machine. `sourceState` re-reads each source to say whether it changed, so only
 * the detail view asks for it; the list does not touch a single source. `press` marks a Try again the person pressed for.
 */
export async function listRegistry(
  client: RegistryClient,
  options?: { sourceState?: boolean; press?: ReadPress },
): Promise<OwnedRegistryList> {
  const path = options?.sourceState === true ? `${SHARED_REGISTRIES_PATH}?sourceState=1` : SHARED_REGISTRIES_PATH;
  return await client.request(path, OwnedRegistryListSchema, { ...options?.press });
}

export async function createRegistry(client: RegistryClient, name: string): Promise<OwnedRegistry> {
  return await client.request(SHARED_REGISTRIES_PATH, OwnedRegistrySchema, {
    method: 'POST',
    ...jsonBody(CreateRegistryRequestSchema.parse({ name })),
  });
}

export async function updateRegistry(
  client: RegistryClient,
  registryId: string,
  change: UpdateRegistryRequest,
): Promise<OwnedRegistry> {
  return await client.request(registryPath(registryId), OwnedRegistrySchema, {
    method: 'PATCH',
    ...jsonBody(UpdateRegistryRequestSchema.parse(change)),
  });
}

/** What this machine says it can do with registries. */
export interface RegistryFeatures {
  /** The item table, the default registry and add-existing (`registries.items.1`). */
  readonly items: boolean;
  /** One-tap Add and its Undo (`registries.quick-add.1`). */
  readonly quickAdd: boolean;
  /** Versions you can read and compare (`registries.versions.1`). */
  readonly versions: boolean;
  /** Make a version current, retire and unretire (`registries.versions.2`). */
  readonly versions2: boolean;
}

/** Every daemon of this build serves every registry route (no version negotiation). */
export const ALL_REGISTRY_FEATURES: RegistryFeatures = { items: true, quickAdd: true, versions: true, versions2: true };

export const NO_REGISTRY_FEATURES: RegistryFeatures = {
  items: false,
  quickAdd: false,
  versions: false,
  versions2: false,
};

/**
 * Reads the machine's advertised features. A machine that cannot be asked offers nothing, so an app that
 * ships before its daemon keeps today's behaviour.
 */
export function readRegistryFeatures(_client: RegistryClient): Promise<RegistryFeatures> {
  return Promise.resolve(ALL_REGISTRY_FEATURES);
}

/** Every skill and MCP server this machine shares, once, with the registries that list it. Needs `registries.items.1`. */
export async function listSharedItems(client: RegistryClient): Promise<OwnedSharedItemList> {
  return await client.request(REGISTRY_ITEMS_PATH, OwnedSharedItemListSchema);
}

const itemPath = (itemId: string): string => `${REGISTRY_ITEMS_PATH}/${encodeURIComponent(itemId)}`;

/** One shared item with every version it keeps and the registries that list it. Needs `registries.items.1`. */
export async function getSharedItem(client: RegistryClient, itemId: string): Promise<OwnedSharedItem> {
  return await client.request(itemPath(itemId), OwnedSharedItemSchema);
}

/** What a person would read differently in version `to` than in `from`. Needs `registries.versions.1`. */
export async function readItemChanges(
  client: RegistryClient,
  itemId: string,
  from: number,
  to: number,
): Promise<RegistryChanges> {
  return await client.request(
    `${itemPath(itemId)}/changes?from=${String(from)}&to=${String(to)}`,
    RegistryChangesSchema,
  );
}

/** Makes a kept version the one every live registry serves, only if `from` is still current. Needs `registries.versions.2`. */
export async function makeVersionCurrent(
  client: RegistryClient,
  itemId: string,
  version: number,
  from: number,
): Promise<PublishedSharedItem> {
  return await client.request(`${itemPath(itemId)}/current`, PublishedSharedItemSchema, {
    method: 'PUT',
    ...jsonBody(MakeCurrentRequestSchema.parse({ version, from })),
  });
}

/** Retires a version (it stops being offered) or brings it back. Needs `registries.versions.2`. */
export async function setVersionRetired(
  client: RegistryClient,
  itemId: string,
  version: number,
  retired: boolean,
): Promise<RetiredVersion> {
  return await client.request(`${itemPath(itemId)}/versions/${String(version)}`, RetiredVersionSchema, {
    method: 'PATCH',
    ...jsonBody(RetireVersionRequestSchema.parse({ retired })),
  });
}

/** Makes this registry the default, where one tap adds. Changes no manifest. Needs `registries.items.1`. */
export async function makeDefault(client: RegistryClient, registryId: string): Promise<OwnedRegistry> {
  return await updateRegistry(client, registryId, { role: 'default' });
}

/**
 * One tap: the daemon reads the source once and either lists it in the default registry (`added`, with an Undo),
 * finds it there (`already`), or writes nothing and hands back what a person must read (`review`).
 * Needs `registries.quick-add.1`.
 */
export async function quickAdd(client: RegistryClient, request: QuickAddRequest): Promise<QuickAddAnswer> {
  return await client.request(QUICK_ADD_PATH, QuickAddAnswerSchema, {
    method: 'POST',
    ...jsonBody(QuickAddRequestSchema.parse(request)),
  });
}

/** Takes back a one-tap Add, with the token its answer carried. */
export async function undoQuickAdd(client: RegistryClient, token: string): Promise<QuickAddUndone> {
  return await client.request(QUICK_ADD_UNDO_PATH, QuickAddUndoneSchema, {
    method: 'POST',
    ...jsonBody(QuickAddUndoRequestSchema.parse({ token })),
  });
}

export async function deleteRegistry(client: RegistryClient, registryId: string): Promise<void> {
  await client.request(registryPath(registryId), DeletedRegistrySchema, { method: 'DELETE' });
}

/** What would be frozen, read from the source as it is now. Writes nothing. */
export async function previewRegistryItem(
  client: RegistryClient,
  registryId: string,
  request: RegistryItemPreviewRequest,
): Promise<RegistryItemPreview> {
  return await client.request(`${registryPath(registryId)}/items/preview`, RegistryItemPreviewSchema, {
    method: 'POST',
    ...jsonBody(RegistryItemPreviewRequestSchema.parse(request)),
  });
}

/** An item this machine already shares, put in another registry at the version that was reviewed. Needs `registries.items.1`. */
export async function addExistingItem(
  client: RegistryClient,
  registryId: string,
  itemId: string,
  version: number,
): Promise<PublishedRegistryItem> {
  return await addRegistryItem(client, registryId, { itemId, version });
}

/** The first version of an item, only if its source still hashes to the previewed digest. */
export async function addRegistryItem(
  client: RegistryClient,
  registryId: string,
  request: AddRegistryItemRequest,
): Promise<PublishedRegistryItem> {
  return await client.request(`${registryPath(registryId)}/items`, PublishedRegistryItemSchema, {
    method: 'POST',
    ...jsonBody(AddRegistryItemRequestSchema.parse(request)),
  });
}

/** The next version of an item, only if its source still hashes to the previewed digest. */
export async function publishRegistryVersion(
  client: RegistryClient,
  registryId: string,
  itemId: string,
  digest: string,
): Promise<PublishedRegistryItem> {
  return await client.request(
    `${registryPath(registryId)}/items/${encodeURIComponent(itemId)}/versions`,
    PublishedRegistryItemSchema,
    { method: 'POST', ...jsonBody(PublishRegistryVersionRequestSchema.parse({ digest })) },
  );
}

export async function withdrawRegistryItem(
  client: RegistryClient,
  registryId: string,
  itemId: string,
): Promise<WithdrawnRegistryItem> {
  return await client.request(
    `${registryPath(registryId)}/items/${encodeURIComponent(itemId)}`,
    WithdrawnRegistryItemSchema,
    { method: 'DELETE' },
  );
}

/** The signed registry file. The daemon signs it as itself, so this is the passkey-gated call. */
export async function exportRegistry(
  client: RegistryClient,
  registryId: string,
  request: ExportRegistryRequest = {},
): Promise<SharedRegistryFile> {
  return await client.request(`${registryPath(registryId)}/export`, SharedRegistryFileSchema, {
    method: 'POST',
    ...jsonBody(ExportRegistryRequestSchema.parse(request)),
  });
}

/** Makes the client for one machine. A registry belongs to a machine, so the connection is an argument. */
export type RegistryClientFactory = (connection: DaemonConnection) => Promise<RegistryClient>;
