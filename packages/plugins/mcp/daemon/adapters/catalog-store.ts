import type { StatePort } from '@ferretry/kernel/contract';
import { EMPTY_MCP_CATALOG_STATE, MCP_CATALOG_STATE, type McpCatalogStateFile } from '../../contract/index.ts';
import type { McpCatalogStore } from '../lib/catalog/service.ts';

/**
 * `state/mcp/catalog.json` through the kernel's state port (atomic, `0600`, format-checked): the repository servers a person
 * approved (by digest) and every on/off switch. It holds no secret and no definition.
 *
 * DAMAGED IS NOT EMPTY. A document that will not read raises, rather than reading as "nothing approved, nothing switched
 * off" and quietly turning every switched-off server back on. Only a machine that never decided anything answers the empty one.
 */
export class StateMcpCatalogStore implements McpCatalogStore {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<McpCatalogStateFile> {
    const read = await this.state.read(MCP_CATALOG_STATE);
    if (!read.ok) throw new Error('catalog.json is not a document this daemon can read');
    return read.value ?? EMPTY_MCP_CATALOG_STATE;
  }

  async write(file: McpCatalogStateFile): Promise<void> {
    await this.state.write(MCP_CATALOG_STATE, file);
  }
}
