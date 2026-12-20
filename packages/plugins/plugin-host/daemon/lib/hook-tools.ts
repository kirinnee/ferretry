import type { ToolHandler } from '@ferretry/kernel/manifest';
import { PluginToolCallInput, PluginToolsListInput } from '../../contract/hook-tools.ts';
import type { LiveDaemonHooks } from './live-hooks.ts';

/** Both handlers run inside the ordinary tool door: Gate, audit and private-output holds apply to added tools too. */
export function addedHookTools(live: LiveDaemonHooks): {
  readonly plugin_tools_list: ToolHandler;
  readonly plugin_tool_call: ToolHandler;
} {
  return {
    plugin_tools_list: async (_call, input) => {
      PluginToolsListInput.parse(input);
      const tools = live.declarations().flatMap(({ hooks }) =>
        hooks.tools.map(tool => ({
          name: tool.name,
          description: tool.summary,
          inputSchema: tool.inputSchema,
        })),
      );
      return { text: JSON.stringify({ tools }), data: { tools } };
    },
    plugin_tool_call: async (_call, input) => {
      const parsed = PluginToolCallInput.parse(input);
      const owner = live.declarations().find(({ hooks }) => hooks.tools.some(tool => tool.name === parsed.name));
      if (owner === undefined) return { text: `There is no running added tool ${parsed.name}.`, isError: true };
      return await live.tool(owner.id, { kind: 'tool', name: parsed.name, input: parsed.input });
    },
  };
}
