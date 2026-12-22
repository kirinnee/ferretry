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

/** Names another launch writer owns, including disabled servers: MCP aliases may never replace them. Values stay private. */
export interface McpLaunchNamesSource {
  /** Empty for a harness this source does not own; a failed read refuses the launch rather than guessing free names. */
  reservedNames(harness: string, runtime: string | undefined): Promise<ReadonlySet<string>>;
  /** Names omitted from the latest launch, including after reattach. Undefined means inclusion cannot be proved. */
  omittedNames?(
    harness: string,
    ferret: string,
  ): ReadonlySet<string> | undefined | Promise<ReadonlySet<string> | undefined>;
}

/** The harness reads its own effective settings; MCP never reads another plugin's configuration. */
export const McpLaunchNames = defineHook('mcp.launch-names', {
  mode: 'contribute',
  item: z.custom<McpLaunchNamesSource>(),
});
