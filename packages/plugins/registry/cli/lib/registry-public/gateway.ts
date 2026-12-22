import { OwnedRegistrySchema } from '../../../contract/wire/shared-registry-owner.ts';
import { RegistryPublicLinkSchema, RegistryVisibilityRequestSchema } from '../../../contract/wire/registry-public.ts';
import { ClientRegistryGateway } from '../registry/gateway.ts';
import type { RegistryApiClient } from '../registry/ports.ts';

export class ClientPublicRegistryGateway {
  constructor(private readonly client: RegistryApiClient) {}
  async list() {
    return await new ClientRegistryGateway(this.client).list();
  }
  async setVisibility(id: string, visibility: 'public' | 'members') {
    const body = RegistryVisibilityRequestSchema.parse({ visibility });
    return OwnedRegistrySchema.parse(
      await this.client.call('PUT /v1/registries/:id/visibility', { params: { id }, body }),
    );
  }
  async link(id: string) {
    return RegistryPublicLinkSchema.parse(
      await this.client.call('GET /v1/registries/:id/public-link', { params: { id } }),
    );
  }
}
