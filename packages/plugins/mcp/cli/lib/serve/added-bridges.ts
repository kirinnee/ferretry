import type { McpToolDefinition } from './tools.ts';

/** Fixed bridge rows. Added tool schemas remain data supplied by the approved child, never executable daemon code. */
export const ADDED_BRIDGE_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'plugin_tools_list',
    plugin: 'plugin-host',
    description: 'List the tools declared by approved running added plugins on this machine.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'plugin_tool_call',
    plugin: 'plugin-host',
    description: 'Call an added plugin tool by name. Its approved running version is checked again for every call.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 100, description: 'A name from plugin_tools_list.' },
        input: { description: 'JSON input for that tool; the added child validates it against its own schema.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
];
