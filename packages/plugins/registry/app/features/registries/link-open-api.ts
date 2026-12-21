import {
  REGISTRY_LINK_OPEN_PATH,
  RegistryLinkOpenedSchema,
  RegistryLinkOpenRequestSchema,
  RegistryLinkInstallPreviewRequestSchema,
  RegistryInstallPreviewSchema,
  RegistryLinkReadySchema,
  type RegistryLinkOpenRequest,
  type RegistryLinkInstallPreviewRequest,
} from '../../../contract/wire/index.ts';
import type { RegistryClient } from '../../lib/registry-client.ts';
const post = (body: unknown) =>
  ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    quiet: false,
  }) as const;
/** A fresh authenticated answer, including unlock, is required BEFORE spending the store fetch. */
export const readyForDownload = (client: RegistryClient) =>
  client.request('/v1/registry/links/ready', RegistryLinkReadySchema, { quiet: false });
export const deliverDownload = (client: RegistryClient, request: RegistryLinkOpenRequest) =>
  client.request(REGISTRY_LINK_OPEN_PATH, RegistryLinkOpenedSchema, post(RegistryLinkOpenRequestSchema.parse(request)));
export const resumeDownload = (client: RegistryClient, openedId: string) =>
  client.request('/v1/registry/links/resume', RegistryLinkOpenedSchema, post({ openedId }));
export const previewDownload = (client: RegistryClient, request: RegistryLinkInstallPreviewRequest) =>
  client.request(
    `/v1/registry-installs/${request.target.scope}/link-preview`,
    RegistryInstallPreviewSchema,
    post(RegistryLinkInstallPreviewRequestSchema.parse(request)),
  );
