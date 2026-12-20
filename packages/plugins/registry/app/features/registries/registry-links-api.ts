/** Download-link owner calls. Only mint and Copy return a credential; keep it in the open sheet alone. */
import {
  REGISTRY_LINKS_PATH,
  CreatedRegistryLinkSchema,
  CreateRegistryLinkRequestSchema,
  OwnedRegistryLinkListSchema,
  OwnedRegistryLinkSchema,
  RegistryLinkPreviewRequestSchema,
  RegistryLinkPreviewSchema,
  RegistryLinkStoreStatusSchema,
  RegistryLinkUrlSchema,
  type CreateRegistryLinkRequest,
  type RegistryLinkPreviewRequest,
} from '../../../contract/wire/index.ts';
import type { RegistryClient } from './registries-api.ts';
import type { ReadPress } from '@ferretry/app/ui';

const pathOf = (id: string): string => `${REGISTRY_LINKS_PATH}/${encodeURIComponent(id)}`;
const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export async function readLinkStore(client: RegistryClient, press?: ReadPress) {
  return await client.request(`${REGISTRY_LINKS_PATH}/store`, RegistryLinkStoreStatusSchema, press);
}

export async function previewDownloadLink(client: RegistryClient, request: RegistryLinkPreviewRequest) {
  return await client.request(
    `${REGISTRY_LINKS_PATH}/preview`,
    RegistryLinkPreviewSchema,
    json(RegistryLinkPreviewRequestSchema.parse(request)),
  );
}

/** The carrier preserves the daemon's fresh share-link passkey step; no proof is handled here. */
export async function makeDownloadLink(client: RegistryClient, request: CreateRegistryLinkRequest) {
  return await client.request(
    REGISTRY_LINKS_PATH,
    CreatedRegistryLinkSchema,
    json(CreateRegistryLinkRequestSchema.parse(request)),
  );
}

export async function listDownloadLinks(client: RegistryClient, itemId?: string, press?: ReadPress) {
  return await client.request(
    itemId === undefined ? REGISTRY_LINKS_PATH : `${REGISTRY_LINKS_PATH}?itemId=${encodeURIComponent(itemId)}`,
    OwnedRegistryLinkListSchema,
    press,
  );
}

export async function copyDownloadLink(client: RegistryClient, id: string) {
  return await client.request(`${pathOf(id)}/copy`, RegistryLinkUrlSchema, { method: 'POST' });
}

export async function endDownloadLink(client: RegistryClient, id: string) {
  return await client.request(pathOf(id), OwnedRegistryLinkSchema, { method: 'DELETE' });
}
