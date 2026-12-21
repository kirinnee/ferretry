import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** Names another launch writer owns, including disabled servers: MCP aliases may never replace them. Values stay private. */
export interface McpLaunchNamesSource {
  /** Empty for a harness this source does not own; a failed read refuses the launch rather than guessing free names. */
  reservedNames(harness: string, runtime: string | undefined): Promise<ReadonlySet<string>>;
}

/** The harness reads its own effective settings; MCP never reads another plugin's configuration. */
export const McpLaunchNames = defineHook('mcp.launch-names', {
  mode: 'contribute',
  item: z.custom<McpLaunchNamesSource>(),
});
