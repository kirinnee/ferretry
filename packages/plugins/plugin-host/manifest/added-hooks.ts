import { route, tool } from '@ferretry/kernel/manifest';
import { PLUGIN_HOOK_AUDIT, PluginToolCallInput, PluginToolsListInput } from '../contract/hook-tools.ts';
import { GUARD_NONE, SKIP_READ, USE_FLEET } from '../contract/policy.ts';

/** Fixed conservative governance for every approved added hook; author-supplied descriptors cannot weaken it. */
const invoke = {
  minimum: 'authenticated',
  caller: 'any',
  capability: USE_FLEET,
  audit: { record: PLUGIN_HOOK_AUDIT },
  guard: 'secrets',
} as const;

export const ADDED_HOOK_ROUTES = [
  route('GET /v1/plugins/commands', { ...invoke, audit: SKIP_READ, guard: GUARD_NONE, noStore: true }),
  route('POST /v1/plugins/added/:id/command', {
    ...invoke,
    noStore: true,
    idempotent: { via: 'kernel', reconcile: 'GET /v1/audit' },
  }),
] as const;

/** Internal providers used by MCP's dynamic list/call seam. They pass through the ordinary kernel tool door. */
export const ADDED_HOOK_TOOLS = [
  tool('plugin_tools_list', {
    ...invoke,
    op: 'read',
    input: PluginToolsListInput,
    summary: 'list approved running added-plugin tools',
  }),
  tool('plugin_tool_call', {
    ...invoke,
    op: 'script',
    input: PluginToolCallInput,
    summary: 'call a currently approved running added-plugin tool',
  }),
] as const;
