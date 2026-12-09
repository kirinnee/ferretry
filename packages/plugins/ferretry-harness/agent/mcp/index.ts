import type { AcpMcpServerSpec, McpContext, McpHost } from '../../contract/index.ts';

/** Connects the launch's MCP servers and captures MCP Apps. Built by the MCP PR (F). */
export async function connectMcp(_servers: readonly AcpMcpServerSpec[], _ctx: McpContext): Promise<McpHost> {
  throw new Error('not built yet');
}
