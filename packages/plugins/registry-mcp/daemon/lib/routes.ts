/** `GET /v1/registry-mcp` and `PUT /v1/registry-mcp/added`: whether this machine reads the MCP Registry list. */
import { type CallContext, jsonResponse, parseBody } from '@ferretry/kernel/contract';
import { type McpRegistryAdded, McpRegistryAddedSchema } from '../../contract/index.ts';

export interface McpRegistrySwitchPort {
  added(): boolean;
  set(added: boolean): Promise<void>;
}

const BODY_LIMIT = { maxBytes: 1024 } as const;

export function registryMcpRoutes(switchPort: McpRegistrySwitchPort) {
  const view = (): McpRegistryAdded => ({ added: switchPort.added() });
  return {
    'GET /v1/registry-mcp': async () => await Promise.resolve(jsonResponse(view())),

    /** Adding a public list makes this machine read an outside host. The manifest asks a person (never a ferret) and `sharing.use`, as for any registry. */
    'PUT /v1/registry-mcp/added': async (call: CallContext) => {
      const request = await parseBody(call.request, McpRegistryAddedSchema, BODY_LIMIT);
      await switchPort.set(request.added);
      return jsonResponse(view());
    },
  };
}
