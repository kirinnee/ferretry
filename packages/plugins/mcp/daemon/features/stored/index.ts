/** `GET /v1/mcp/stored` and `POST /v1/mcp/stored/:name/use` (see `lib/stored/service.ts`). */
import {
  ApiError,
  decodeParameter,
  type ConfigCollectionDef,
  jsonResponse,
  type KernelPorts,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import { MCP_CONFIG, McpServerAdded, type McpItem } from '../../../contract/index.ts';
import { McpStoredListSchema, McpStoredUsedSchema, McpStoredUseRequestSchema } from '../../../contract/stored.ts';
import { shownCandidate } from '../../lib/adopt/service.ts';
import { plainVariables } from '../../lib/adopt/env-forms.ts';
import { parseBody } from '../../lib/body.ts';
import { addLayer } from '../../lib/session/login-target.ts';
import { SessionMcpRefusal } from '../../lib/session/service.ts';
import { McpStoredService } from '../../lib/stored/service.ts';
import { maskedText } from '../../masked-text.ts';
import { adoptKey } from '../adopt/index.ts';

export interface StoredFeatureDeps {
  readonly kernel: Pick<KernelPorts, 'config' | 'redaction' | 'events' | 'paths'>;
  readonly runtimes: { current(): Pick<RuntimesApi, 'profiles' | 'changeProfileLayers'> | undefined };
}

export function storedRoutes({ kernel, runtimes }: StoredFeatureDeps): {
  readonly 'GET /v1/mcp/stored': RouteHandler;
  readonly 'POST /v1/mcp/stored/:name/use': RouteHandler;
} {
  const definition = MCP_CONFIG as ConfigCollectionDef<McpItem>;
  const redact = maskedText(kernel.redaction);
  const exists = async (path: string): Promise<boolean> => {
    const at = await kernel.paths.checkDirectory(path);
    return at.ok || at.error.present === true;
  };
  const runtimesNow = () => runtimes.current() as RuntimesApi;
  const service = new McpStoredService({
    key: adoptKey,
    items: () => kernel.config.collection(definition),
    profiles: async () => await runtimes.current()?.profiles(),
    show: async declaration =>
      await shownCandidate(
        declaration,
        declaration.transport === 'stdio' ? await plainVariables(declaration.env, exists) : new Set<string>(),
        redact,
      ),
    etag: async name => await kernel.config.etag(definition, name),
    waiting: name => {
      const status = kernel.config.fileState(MCP_CONFIG, name);
      return status.state === 'held' ? status.sentences : undefined;
    },
    write: async (name, patch, ifMatch) => await kernel.config.writeAsCaller(MCP_CONFIG, name, { patch }, { ifMatch }),
    // A profile was listed or carried, so Runtimes answered a moment ago.
    layer: async (profile, layer, governance) => await addLayer(runtimesNow(), profile, layer, governance),
    unlayer: async (layer, governance) =>
      await runtimesNow().changeProfileLayers(
        { kind: 'remove-everywhere', layer: layer as `mcp/${string}` },
        governance,
      ),
  });

  const reply = async (work: () => Promise<unknown>) =>
    jsonResponse(
      await work().catch(error => {
        if (error instanceof SessionMcpRefusal) throw new ApiError(error.status, error.message, error.code);
        throw error;
      }),
    );

  return {
    'GET /v1/mcp/stored': async () => await reply(async () => McpStoredListSchema.parse(await service.list())),
    'POST /v1/mcp/stored/:name/use': async call => {
      const request = await parseBody(call.request, McpStoredUseRequestSchema);
      const name = decodeParameter(call.params.get('name') ?? '');
      if (name === undefined || name === '')
        throw new ApiError(400, 'the server name in the path is not usable', 'mcp_name_unusable');
      return await reply(async () => {
        const used = McpStoredUsedSchema.parse(await service.use(name, request, call.governance));
        if (!('off' in request) && used.held.length === 0)
          kernel.events.publish(McpServerAdded, { name, scope: used.everywhere ? 'machine' : 'login' });
        return used;
      });
    },
  };
}
