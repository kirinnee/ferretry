import {
  type RegistryFindAnswer,
  RegistryFindAnswerSchema,
  type RegistryFindOpened,
  RegistryFindOpenedSchema,
  type RegistryFindQuery,
  RegistryFindQuerySchema,
} from '../../../contract/index.ts';
import type { IItemGateway, ItemApiClient } from './ports.ts';

/**
 * Speaks Find's two read routes through the shell's guarded client. The query is checked against the contract's own
 * schema before it is sent, and every answer is parsed by the contract's own schema before it is shown.
 */
export class ClientItemGateway implements IItemGateway {
  constructor(private readonly client: ItemApiClient) {}

  async find(query: Partial<Record<keyof RegistryFindQuery, string>>): Promise<RegistryFindAnswer> {
    RegistryFindQuerySchema.parse(query);
    // The wire carries strings; the schema's defaults are the daemon's to fill in, so only what was given is sent.
    const wire = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined)) as Record<
      string,
      string
    >;
    return RegistryFindAnswerSchema.parse(
      await this.client.call('GET /v1/registry-find', Object.keys(wire).length === 0 ? {} : { query: wire }),
    );
  }

  async open(id: string): Promise<RegistryFindOpened> {
    return RegistryFindOpenedSchema.parse(await this.client.call('GET /v1/registry-find/:id', { params: { id } }));
  }
}
