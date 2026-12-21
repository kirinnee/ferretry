import {
  type MakeSitePreview,
  MakeSitePreviewSchema,
  type MakeSiteRequest,
  MakeSiteRequestSchema,
} from '../../../contract/wire/registry-site.ts';
import type { RegistryApiClient } from '../registry/ports.ts';
import type { ISiteGateway } from './ports.ts';

/** Speaks the site route through the shell's guarded client, checking the request and parsing the answer. */
export class ClientSiteGateway implements ISiteGateway {
  constructor(private readonly client: RegistryApiClient) {}

  async preview(request: MakeSiteRequest): Promise<MakeSitePreview> {
    const body = MakeSiteRequestSchema.parse(request);
    return MakeSitePreviewSchema.parse(await this.client.call('POST /v1/registry-site/preview', { body }));
  }
}
