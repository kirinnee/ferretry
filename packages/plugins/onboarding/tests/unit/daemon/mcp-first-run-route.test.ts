import { describe, expect, test } from 'bun:test';
import { device, testHost } from '@ferretry/kernel/testing';
import { DEFAULT_GATE_CONFIG, DEFAULT_GATE_SECURITY } from '@ferretry/core-gate/contract';
import { deviceStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { McpScanViewSchema } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';
import { mcpFirstRunRoutes } from '../../../daemon/routes/mcp-first-run.ts';
import manifest from '../../../manifest.ts';

describe('GET /v1/onboarding/mcp/scan', () => {
  test('is a read for any caller with fleet use, and never stored', () => {
    const route = manifest.actions.routes.find(entry => entry.key === 'GET /v1/onboarding/mcp/scan');
    expect(route).toMatchObject({ minimum: 'operator', caller: 'any', noStore: true });
  });
  test('admits the real scan route for a fleet.use-only device and refuses an ungranted one', async () => {
    // Arrange
    const subject = await testHost({ plugins: [daemon] });
    try {
      // Act
      const actual = await subject.request('GET', '/v1/onboarding/mcp/scan', {
        as: device('limited', ['fleet.use']),
      });
      const refused = await subject.request('GET', '/v1/onboarding/mcp/scan', { as: device('none', []) });
      const write = await subject.request('POST', '/v1/onboarding/reset', {
        as: device('limited', ['fleet.use']),
      });

      // Assert
      expect(actual.status).toBe(200);
      expect(McpScanViewSchema.safeParse(actual.json()).success).toBe(true);
      expect(refused.status).toBe(403);
      expect(write.status).toBe(403);
    } finally {
      await subject.stop();
    }
  });
  test('a scan does not ask for per-act confirmation', async () => {
    // Arrange
    const gate = new StandInAdmission(
      () => deviceStanding('phone'),
      () => ({ ...DEFAULT_GATE_CONFIG, security: { ...DEFAULT_GATE_SECURITY, stepUpOnActions: true } }),
    );
    const subject = await testHost({ plugins: [daemon], gate });
    try {
      // Act
      const actual = await subject.request('GET', '/v1/onboarding/mcp/scan', { as: device('phone') });

      // Assert
      expect(actual.status).toBe(200);
    } finally {
      await subject.stop();
    }
  });
  test('answers the scan as JSON', async () => {
    const view = McpScanViewSchema.parse({ rows: [], problems: ['MCP is off.'] });
    const answer = await mcpFirstRunRoutes(async () => view)['GET /v1/onboarding/mcp/scan']({} as never);
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body as string)).toEqual(view);
  });
});
