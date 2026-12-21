import {
  OwnedRegistrySchema,
  RegistryPublicLinkSchema,
  RegistryVisibilityRequestSchema,
} from '../../../contract/wire/index.ts';
import type { RegistryClient } from '../../lib/registry-client.ts';

/** The carrier handles the publish-registry passkey and retries the one confirmed act. */
export function setPublicVisibility(client: RegistryClient, id: string, visibility: 'public' | 'members') {
  return client.request(`/v1/registries/${encodeURIComponent(id)}/visibility`, OwnedRegistrySchema, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(RegistryVisibilityRequestSchema.parse({ visibility })),
  });
}
export function readPublicLink(client: RegistryClient, id: string) {
  return client.request(`/v1/registries/${encodeURIComponent(id)}/public-link`, RegistryPublicLinkSchema);
}
