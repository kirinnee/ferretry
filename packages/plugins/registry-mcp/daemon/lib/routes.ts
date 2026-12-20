/** `GET /v1/registry-mcp` and `PUT /v1/registry-mcp/added`: whether this machine reads the MCP Registry list. */
import { type CallContext, jsonResponse, parseBody } from '@ferretry/kernel/contract';
import { McpRegistryAddedSchema, type McpRegistryStatus } from '../../contract/index.ts';

export interface McpRegistrySwitchPort {
  /** Where the list stands, as the person is told. */
  status(): Promise<McpRegistryStatus>;
  /** Turns it on or off. Off forgets what was read and deletes the cache file. */
  set(added: boolean): Promise<void>;
}

const BODY_LIMIT = { maxBytes: 1024 } as const;

export function registryMcpRoutes(switchPort: McpRegistrySwitchPort) {
  return {
    'GET /v1/registry-mcp': async () => jsonResponse(await switchPort.status()),

    /** Adding a public list makes this machine read an outside host. The manifest asks a person (never a ferret) and `sharing.use`, as for any registry. */
    'PUT /v1/registry-mcp/added': async (call: CallContext) => {
      const request = await parseBody(call.request, McpRegistryAddedSchema, BODY_LIMIT);
      await switchPort.set(request.added);
      return jsonResponse(await switchPort.status());
    },
  };
}
