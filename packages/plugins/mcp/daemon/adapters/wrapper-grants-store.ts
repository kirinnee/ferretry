import type { StatePort } from '@ferretry/kernel/contract';
import { MCP_WRAPPER_GRANTS_STATE, type McpWrapperGrantsFile, EMPTY_MCP_WRAPPER_GRANTS } from '../../contract/index.ts';
import type { GrantStore } from '../lib/wrapper/ledger.ts';

/**
 * `state/mcp/wrapper-grants.json` through the kernel's state port (atomic, `0600`, format-checked): the digests of the credentials
 * the wrappers accept and the port each listens on. A file that will not read is `damaged`, never "empty": the ledger fails closed.
 */
export class StateGrantStore implements GrantStore {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<McpWrapperGrantsFile | 'damaged'> {
    const read = await this.state.read(MCP_WRAPPER_GRANTS_STATE);
    if (!read.ok) return 'damaged';
    return read.value ?? EMPTY_MCP_WRAPPER_GRANTS;
  }

  async write(file: McpWrapperGrantsFile): Promise<void> {
    await this.state.write(MCP_WRAPPER_GRANTS_STATE, file);
  }
}
