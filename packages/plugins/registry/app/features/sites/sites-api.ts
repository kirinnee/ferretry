/** Marketplace calls use the same daemon client and refusal sentences as the rest of Sharing. */
import { z } from 'zod';
import type { ReadPress } from '@ferretry/app/ui';
import {
  AddRegistrySiteRequestSchema,
  MakeSitePreviewSchema,
  MakeSiteRequestSchema,
  REGISTRY_SITE_PREVIEW_PATH,
  REGISTRY_SITES_PATH,
  RegistrySiteSchema,
  RegistrySitesAnswerSchema,
  SiteListIdSchema,
  type MakeSiteRequest,
} from '../../../contract/wire/registry-site.ts';
import type { RegistryClient } from '../registries/registries-api.ts';

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export async function listSites(client: RegistryClient, press?: ReadPress) {
  return await client.request(REGISTRY_SITES_PATH, RegistrySitesAnswerSchema, press);
}

export async function addSite(client: RegistryClient, address: string) {
  return await client.request(
    REGISTRY_SITES_PATH,
    RegistrySiteSchema,
    post(AddRegistrySiteRequestSchema.parse({ address })),
  );
}

export async function removeSite(client: RegistryClient, id: string) {
  return await client.request(
    `${REGISTRY_SITES_PATH}/${encodeURIComponent(SiteListIdSchema.parse(id))}`,
    z.strictObject({ removed: SiteListIdSchema }),
    { method: 'DELETE' },
  );
}

export async function previewSite(client: RegistryClient, request: MakeSiteRequest) {
  return await client.request(
    REGISTRY_SITE_PREVIEW_PATH,
    MakeSitePreviewSchema,
    post(MakeSiteRequestSchema.parse(request)),
  );
}
