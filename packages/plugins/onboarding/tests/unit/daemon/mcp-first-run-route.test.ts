import { describe, expect, test } from 'bun:test';
import { McpScanViewSchema } from '../../../contract/index.ts';
import { mcpFirstRunRoutes } from '../../../daemon/routes/mcp-first-run.ts';
import manifest from '../../../manifest.ts';

describe('GET /v1/onboarding/mcp/scan', () => {
  test('is a read for any caller with fleet configure, and never stored', () => {
    const route = manifest.actions.routes.find(entry => entry.key === 'GET /v1/onboarding/mcp/scan');
    expect(route).toMatchObject({ minimum: 'operator', caller: 'any', noStore: true });
  });
  test('answers the scan as JSON', async () => {
    const view = McpScanViewSchema.parse({ rows: [], problems: ['MCP is off.'] });
    const answer = await mcpFirstRunRoutes(async () => view)['GET /v1/onboarding/mcp/scan']({} as never);
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body as string)).toEqual(view);
  });
});
