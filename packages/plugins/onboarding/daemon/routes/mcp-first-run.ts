/**
 * The MCP first run's routes. Thin: call the step's reader, answer what it says. Names, addresses and key NAMES only; never a value.
 */
import { jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import type { McpScanView } from '../../contract/index.ts';

export function mcpFirstRunRoutes(scan: () => Promise<McpScanView>) {
  const scanRoute: RouteHandler = async () => jsonResponse(await scan());
  return { 'GET /v1/onboarding/mcp/scan': scanRoute } as const;
}
