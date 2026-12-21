import { definePlugin, panel, route } from '@ferretry/kernel/manifest';
import {
  AUDIT,
  GUARD_NONE,
  REGISTRY_ADD_LIST_SLOT,
  RegistryFindSources,
  SKIP_READ,
  USE,
} from '@ferretry/plugin-registry/contract';
import {
  MCP_REGISTRY_HOST,
  MCP_REGISTRY_LIST_ID,
  McpRegistryCacheHeadFile,
  McpRegistryCachePartFile,
  McpRegistrySwitch,
  REGISTRY_MCP,
} from './contract/index.ts';

/**
 * The official MCP Registry as a public list in Find (RG-4). Off until the person adds it: the switch is this plugin's own
 * `state/registry-mcp/switch.json`, written by `PUT /v1/registry-mcp/added` on the same grant and passkey as making any
 * other registry (`sharing.use`, a person, recorded as `registry.changed`). Off, the list is not in Find and nothing is read.
 */
export default definePlugin({
  id: REGISTRY_MCP,
  title: 'MCP Registry',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['item'],

  actions: {
    routes: [
      route('GET /v1/registry-mcp', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('PUT /v1/registry-mcp/added', {
        naturallyIdempotent: 'sets the switch to the stated value; repeating it leaves the same switch',
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryChanged },
        guard: GUARD_NONE,
      }),
      // What the list offers, read once before it is added: it reaches the official host, so it is a person's act, and it keeps nothing.
      route('POST /v1/registry-mcp/offers', {
        naturallyIdempotent: 'reads one page of the official list and keeps nothing; repeating it changes nothing',
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { skip: 'reads an outside host once and keeps nothing; adding the list is what is recorded' },
        guard: GUARD_NONE,
      }),
    ],
  },

  // Its row in "Add a registry": Registries offers the slot, this plugin draws into it. Off, the row is gone.
  ui: { panels: [panel(REGISTRY_ADD_LIST_SLOT, { id: 'mcp-registry', order: 10 })] },

  data: { state: [McpRegistrySwitch, McpRegistryCacheHeadFile, McpRegistryCachePartFile] },
  hooks: { takes: [{ hook: RegistryFindSources, key: MCP_REGISTRY_LIST_ID }] },

  // The list's one official host, and nothing else.
  permissions: { network: [MCP_REGISTRY_HOST] },
});
