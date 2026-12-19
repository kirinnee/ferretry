import { describe, expect, test } from 'bun:test';
import type { ApiRequest, CallContext } from '@ferretry/kernel/contract';
import { inventoryRoutes, type McpInventorySubsystem } from '../../daemon/routes.ts';
import { McpInventoryRefusal } from '../../daemon/lib/inventory/service.ts';

/** The three routes of repository trust: read what was approved, narrow one, take one back. */

const ID = '0123456789abcdef';
const unused = async (): Promise<never> => {
  throw new Error('not used here');
};

function routes(over: Partial<McpInventorySubsystem> = {}) {
  const seen: unknown[] = [];
  const subsystem: McpInventorySubsystem = {
    machine: unused,
    ferret: unused,
    check: unused,
    approvePreview: unused,
    approve: async (ferret, request) => {
      seen.push(['approve', ferret, request]);
      return { name: 'build', approval: 'approved', awaitingTrust: false, changed: true, scope: 'org', orgHeld: true };
    },
    switchRow: unused,
    trust: async () => ({
      items: [{ id: ID, scope: 'repo', label: 'github.com/o/r', servers: ['build'], rides: true, narrow: ['exact'] }],
    }),
    revokeTrust: async id => {
      seen.push(['revoke', id]);
      return { changed: true };
    },
    narrowTrust: async request => {
      seen.push(['narrow', request]);
      return { changed: true };
    },
    ...over,
  };
  return { handlers: inventoryRoutes(subsystem), seen };
}

const call = (body?: unknown, params: [string, string][] = []): CallContext =>
  ({
    params: new Map(params),
    request: { text: async () => JSON.stringify(body) } as ApiRequest,
  }) as unknown as CallContext;

describe('the trust routes', () => {
  test('GET lists every approval', async () => {
    const answer = await routes().handlers['GET /v1/mcp/trust'](call());
    expect(answer.status).toBe(200);
    expect(JSON.parse(String(answer.body)).items[0]).toMatchObject({ id: ID, scope: 'repo', servers: ['build'] });
  });

  test('revoke and narrow carry the approval id and the scope it is narrowed to, and nothing else', async () => {
    const { handlers, seen } = routes();
    expect((await handlers['POST /v1/mcp/trust/revoke'](call({ id: ID }))).status).toBe(200);
    expect((await handlers['POST /v1/mcp/trust/narrow'](call({ id: ID, to: 'branch' }))).status).toBe(200);
    expect(seen).toEqual([
      ['revoke', ID],
      ['narrow', { id: ID, to: 'branch' }],
    ]);
    await expect(handlers['POST /v1/mcp/trust/narrow'](call({ id: ID, to: 'org' }))).rejects.toMatchObject({
      status: 400,
    });
    await expect(handlers['POST /v1/mcp/trust/revoke'](call({ id: 'not-an-id' }))).rejects.toMatchObject({
      status: 400,
    });
  });

  test('a refusal of the catalog is the caller’s answer, with its code', async () => {
    const { handlers } = routes({
      revokeTrust: async () => {
        throw new McpInventoryRefusal(404, 'mcp_trust_unknown', 'gone');
      },
    });
    await expect(handlers['POST /v1/mcp/trust/revoke'](call({ id: ID }))).rejects.toMatchObject({
      status: 404,
      code: 'mcp_trust_unknown',
    });
  });

  test('approving carries the scope and the riding choice through to the catalog, and answers what happened', async () => {
    const { handlers, seen } = routes();
    const answer = await handlers['POST /v1/ferrets/:ferretId/mcp/servers/approve'](
      call({ id: 'abc', digest: 'a'.repeat(64), scope: 'org', rides: false }, [['ferretId', 'f1']]),
    );
    expect(seen).toEqual([['approve', 'f1', { id: 'abc', digest: 'a'.repeat(64), scope: 'org', rides: false }]]);
    expect(JSON.parse(String(answer.body))).toMatchObject({ scope: 'org', orgHeld: true });
  });
});
