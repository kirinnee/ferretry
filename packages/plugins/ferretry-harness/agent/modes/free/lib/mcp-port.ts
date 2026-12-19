// Written for Ferretry; the idea (MCP reached from bash, never turned into model tools) is microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/mcp.py — MIT, Copyright (c) Microsoft Corporation.
import type { ToolHost } from '../../../../contract/index.ts';

/** What a bash command needs from the MCP servers: which there are, what a server offers, and one call. */
export interface McpPort {
  servers(): readonly string[];
  listTools(
    server: string,
  ): readonly { readonly name: string; readonly description?: string; readonly inputSchema?: unknown }[];
  callTool(
    server: string,
    tool: string,
    args: unknown,
    signal: AbortSignal,
  ): Promise<{ readonly isError: boolean; readonly text: string }>;
}

const SEPARATOR = '__';

/**
 * The MCP servers as the host lists them: a tool of server `s` is `s__<tool>` (the contract's `exposedAs`), so the servers are the
 * prefixes. A name without the separator is one of the host's own tools and no server's.
 */
export function mcpPortOf(host: ToolHost): McpPort {
  const split = (name: string): { server: string; tool: string } | null => {
    const at = name.indexOf(SEPARATOR);
    return at > 0 ? { server: name.slice(0, at), tool: name.slice(at + SEPARATOR.length) } : null;
  };
  return {
    servers: () => [...new Set(host.list().flatMap(spec => split(spec.name)?.server ?? []))],
    listTools: server =>
      host.list().flatMap(spec => {
        const parts = split(spec.name);
        return parts && parts.server === server
          ? [{ name: parts.tool, description: spec.description, inputSchema: spec.input }]
          : [];
      }),
    callTool: async (server, tool, args, signal) => {
      const outcome = await host.call(`${server}${SEPARATOR}${tool}`, args, signal);
      return { isError: !outcome.ok, text: outcome.text };
    },
  };
}
