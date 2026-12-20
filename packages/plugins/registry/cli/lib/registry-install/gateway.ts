import {
  type RegistryInstalled,
  RegistryInstalledSchema,
  RegistryInstallIdSchema,
  type RegistryInstallList,
  RegistryInstallListSchema,
  type RegistryInstallPreview,
  type RegistryInstallPreviewRequest,
  RegistryInstallPreviewRequestSchema,
  RegistryInstallPreviewSchema,
  type RegistryInstallRemoved,
  RegistryInstallRemovedSchema,
  type RegistryInstallRequest,
  RegistryInstallRequestSchema,
  type RegistryInstallScope,
} from '../../../contract/wire/index.ts';
import type { RegistryInstallApiClient, IRegistryInstallGateway } from './ports.ts';

/**
 * Today's four installer calls of the protocol client, through the shell's guarded client. Each scope names its own
 * route key, as today each dialled its own literal path.
 */
export class ClientRegistryInstallGateway implements IRegistryInstallGateway {
  constructor(private readonly client: RegistryInstallApiClient) {}

  async previewRegistryInstall(
    scope: RegistryInstallScope,
    request: RegistryInstallPreviewRequest,
  ): Promise<RegistryInstallPreview> {
    const body = RegistryInstallPreviewRequestSchema.parse(request);
    return RegistryInstallPreviewSchema.parse(
      scope === 'machine'
        ? await this.client.call('POST /v1/registry-installs/machine/preview', { body })
        : scope === 'project'
          ? await this.client.call('POST /v1/registry-installs/project/preview', { body })
          : await this.client.call('POST /v1/registry-installs/runtime/preview', { body }),
    );
  }

  async applyRegistryInstall(scope: RegistryInstallScope, request: RegistryInstallRequest): Promise<RegistryInstalled> {
    const body = RegistryInstallRequestSchema.parse(request);
    return RegistryInstalledSchema.parse(
      scope === 'machine'
        ? await this.client.call('POST /v1/registry-installs/machine', { body })
        : scope === 'project'
          ? await this.client.call('POST /v1/registry-installs/project', { body })
          : await this.client.call('POST /v1/registry-installs/runtime', { body }),
    );
  }

  async registryInstalls(): Promise<RegistryInstallList> {
    return RegistryInstallListSchema.parse(await this.client.call('GET /v1/registry-installs'));
  }

  async removeRegistryInstall(scope: RegistryInstallScope, installId: string): Promise<RegistryInstallRemoved> {
    const params = { installId: RegistryInstallIdSchema.parse(installId) };
    return RegistryInstallRemovedSchema.parse(
      scope === 'machine'
        ? await this.client.call('DELETE /v1/registry-installs/machine/:installId', { params })
        : scope === 'project'
          ? await this.client.call('DELETE /v1/registry-installs/project/:installId', { params })
          : await this.client.call('DELETE /v1/registry-installs/runtime/:installId', { params }),
    );
  }
}
