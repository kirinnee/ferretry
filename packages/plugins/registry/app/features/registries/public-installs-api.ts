import {
  REGISTRY_PUBLIC_OPEN_PATH,
  RegistryPublicOpenedSchema,
  RegistryPublicOpenRequestSchema,
  RegistryPublicInstallPreviewRequestSchema,
  RegistryInstallPreviewSchema,
  type RegistryPublicLocator,
  type RegistryPublicOpened,
  type RegistryPublicInstallPreviewRequest,
  type RegistryInstallPreview,
} from '../../../contract/wire/index.ts';
import type { RegistryClient } from '../../lib/registry-client.ts';

export async function openPublicItem(
  client: RegistryClient,
  locator: RegistryPublicLocator,
): Promise<RegistryPublicOpened> {
  return await client.request(REGISTRY_PUBLIC_OPEN_PATH, RegistryPublicOpenedSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(RegistryPublicOpenRequestSchema.parse({ public: locator })),
  });
}
export async function previewPublicItem(
  client: RegistryClient,
  request: RegistryPublicInstallPreviewRequest,
): Promise<RegistryInstallPreview> {
  return await client.request(
    `/v1/registry-installs/${request.target.scope}/public-preview`,
    RegistryInstallPreviewSchema,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(RegistryPublicInstallPreviewRequestSchema.parse(request)),
    },
  );
}
