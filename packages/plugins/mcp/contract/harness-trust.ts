import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * What a harness's plugin answers about its own launch, for the inventory's wording (Kiro's `trustWorkspace` switch: a chat launch
 * carries `--trust-workspace` while it is on). MCP OFFERS this hook and the harness plugin takes it, so MCP reaches no harness plugin
 * and the plugin graph stays acyclic (Kiro uses MCP for the required repository-files gate). Absent or not answered: not trusted.
 */
export interface McpHarnessTrustSource {
  /** Whether a launch of `harness` is told to trust every folder it opens; false for a harness this source does not speak for. */
  trustsWorkspace(harness: string): boolean;
}

export const McpHarnessTrust = defineHook('mcp.harness-trust', {
  mode: 'contribute',
  item: z.custom<McpHarnessTrustSource>(),
});
