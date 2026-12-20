import {
  type RegistryMemberRegistryRemoved,
  RegistryMemberRegistryRemovedSchema,
  type RegistryMemberKeyRemoved,
  RegistryMemberKeyRemovedSchema,
  type RegistryMemberList,
  RegistryMemberListSchema,
  RegistryMemberRenameRequestSchema,
  type RegistryMemberRevoked,
  RegistryMemberRevokedSchema,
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
import type { ISharingGateway, SharingApiClient } from './ports.ts';

/** Speaks the owner's sharing routes through the shell's guarded client, validating each body and parsing each response. */
export class ClientSharingGateway implements ISharingGateway {
  constructor(private readonly client: SharingApiClient) {}

  async mint(request: RegistryShareMintRequest): Promise<RegistryShareMintResponse> {
    const body = RegistryShareMintRequestSchema.parse(request);
    return RegistryShareMintResponseSchema.parse(await this.client.call('POST /v1/registry-shares', { body }));
  }

  async shares(): Promise<RegistryShareList> {
    return RegistryShareListSchema.parse(await this.client.call('GET /v1/registry-shares'));
  }

  async endShare(shareId: string): Promise<RegistryShareView> {
    return RegistryShareViewSchema.parse(
      await this.client.call('DELETE /v1/registry-shares/:shareId', { params: { shareId } }),
    );
  }

  async members(): Promise<RegistryMemberList> {
    return RegistryMemberListSchema.parse(await this.client.call('GET /v1/registry-members'));
  }

  async renameMember(memberId: string, label: string): Promise<RegistryMemberView> {
    const body = RegistryMemberRenameRequestSchema.parse({ label });
    return RegistryMemberViewSchema.parse(
      await this.client.call('PATCH /v1/registry-members/:memberId', { params: { memberId }, body }),
    );
  }

  async revokeMember(memberId: string): Promise<RegistryMemberRevoked> {
    return RegistryMemberRevokedSchema.parse(
      await this.client.call('DELETE /v1/registry-members/:memberId', { params: { memberId } }),
    );
  }

  async removeKey(memberId: string, keyId: string): Promise<RegistryMemberKeyRemoved> {
    return RegistryMemberKeyRemovedSchema.parse(
      await this.client.call('DELETE /v1/registry-members/:memberId/keys/:keyId', { params: { memberId, keyId } }),
    );
  }

  async removeRegistry(memberId: string, registryId: string): Promise<RegistryMemberRegistryRemoved> {
    return RegistryMemberRegistryRemovedSchema.parse(
      await this.client.call('DELETE /v1/registry-members/:memberId/registries/:registryId', {
        params: { memberId, registryId },
      }),
    );
  }
}
