import {
  type AddRegistryItemRequest,
  AddRegistryItemRequestSchema,
  type RegistryItemPreview,
  type RegistryItemPreviewRequest,
  RegistryItemPreviewRequestSchema,
  RegistryItemPreviewSchema,
  type CreateRegistryRequest,
  CreateRegistryRequestSchema,
  type DeletedRegistry,
  DeletedRegistrySchema,
  type ExportRegistryRequest,
  ExportRegistryRequestSchema,
  type OwnedRegistry,
  type OwnedRegistryList,
  OwnedRegistryListSchema,
  OwnedRegistrySchema,
  type OwnedSharedItem,
  type OwnedSharedItemList,
  OwnedSharedItemListSchema,
  OwnedSharedItemSchema,
  type PublishRegistryVersionRequest,
  PublishRegistryVersionRequestSchema,
  type PublishedRegistryItem,
  PublishedRegistryItemSchema,
  type SharedRegistryFile,
  SharedRegistryFileSchema,
  type UpdateRegistryRequest,
  UpdateRegistryRequestSchema,
  type WithdrawnRegistryItem,
  WithdrawnRegistryItemSchema,
} from '../../../contract/wire/index.ts';
import type { RegistryApiClient, IRegistryGateway } from './ports.ts';

/**
 * Speaks the owner's registry routes through the shell's guarded client, validating each body and parsing each
 * response. Each call names its manifest route key, so the client checks it against this plugin's inventory entry.
 */
export class ClientRegistryGateway implements IRegistryGateway {
  constructor(private readonly client: RegistryApiClient) {}

  async list(options: { readonly sourceState: boolean } = { sourceState: false }): Promise<OwnedRegistryList> {
    return OwnedRegistryListSchema.parse(
      await this.client.call('GET /v1/registries', options.sourceState ? { query: { sourceState: '1' } } : {}),
    );
  }

  async listItems(): Promise<OwnedSharedItemList> {
    return OwnedSharedItemListSchema.parse(await this.client.call('GET /v1/registry-items'));
  }

  async getItem(itemId: string): Promise<OwnedSharedItem> {
    return OwnedSharedItemSchema.parse(
      await this.client.call('GET /v1/registry-items/:itemId', { params: { itemId } }),
    );
  }

  async create(request: CreateRegistryRequest): Promise<OwnedRegistry> {
    const body = CreateRegistryRequestSchema.parse(request);
    return OwnedRegistrySchema.parse(await this.client.call('POST /v1/registries', { body }));
  }

  async update(registryId: string, request: UpdateRegistryRequest): Promise<OwnedRegistry> {
    const body = UpdateRegistryRequestSchema.parse(request);
    return OwnedRegistrySchema.parse(
      await this.client.call('PATCH /v1/registries/:id', { params: { id: registryId }, body }),
    );
  }

  async remove(registryId: string): Promise<DeletedRegistry> {
    return DeletedRegistrySchema.parse(
      await this.client.call('DELETE /v1/registries/:id', { params: { id: registryId } }),
    );
  }

  async preview(registryId: string, request: RegistryItemPreviewRequest): Promise<RegistryItemPreview> {
    const body = RegistryItemPreviewRequestSchema.parse(request);
    return RegistryItemPreviewSchema.parse(
      await this.client.call('POST /v1/registries/:id/items/preview', { params: { id: registryId }, body }),
    );
  }

  async add(registryId: string, request: AddRegistryItemRequest): Promise<PublishedRegistryItem> {
    const body = AddRegistryItemRequestSchema.parse(request);
    return PublishedRegistryItemSchema.parse(
      await this.client.call('POST /v1/registries/:id/items', { params: { id: registryId }, body }),
    );
  }

  async publishVersion(
    registryId: string,
    itemId: string,
    request: PublishRegistryVersionRequest,
  ): Promise<PublishedRegistryItem> {
    const body = PublishRegistryVersionRequestSchema.parse(request);
    return PublishedRegistryItemSchema.parse(
      await this.client.call('POST /v1/registries/:id/items/:itemId/versions', {
        params: { id: registryId, itemId },
        body,
      }),
    );
  }

  async withdraw(registryId: string, itemId: string): Promise<WithdrawnRegistryItem> {
    return WithdrawnRegistryItemSchema.parse(
      await this.client.call('DELETE /v1/registries/:id/items/:itemId', { params: { id: registryId, itemId } }),
    );
  }

  async export(registryId: string, request: ExportRegistryRequest): Promise<SharedRegistryFile> {
    const body = ExportRegistryRequestSchema.parse(request);
    return SharedRegistryFileSchema.parse(
      await this.client.call('POST /v1/registries/:id/export', { params: { id: registryId }, body }),
    );
  }
}
