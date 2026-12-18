import { describe, expect, test } from 'bun:test';
import type { ApiRequest, CallContext } from '@ferretry/kernel/contract';
import { McpInventoryRefusal } from '../../../daemon/lib/inventory/service.ts';
import { repoFilesRoutes } from '../../../daemon/routes.ts';

/** The two routes of a repository's harness files: read what they would run, approve exactly that. */

const DIGEST = 'a'.repeat(64);
const call = (body?: unknown): CallContext =>
  ({
    params: new Map([['ferretId', 'ferret-1']]),
    request: { text: async () => JSON.stringify(body) } as ApiRequest,
  }) as unknown as CallContext;

describe('the repository-files routes', () => {
  test('GET answers what the files would run, in the contract’s shape', async () => {
    const seen: string[] = [];
    const routes = repoFilesRoutes({
      read: async id => {
        seen.push(id);
        return {
          state: 'pending',
          folder: '/work/app',
          entries: [{ file: '.claude/settings.json', kind: 'hook', label: 'hooks.Stop[0].hooks[0]', text: 'echo' }],
          digest: DIGEST,
        };
      },
      approve: async () => ({ approval: 'approved', changed: true, resumed: 0 }),
    });
    const answer = await routes['GET /v1/ferrets/:ferretId/mcp/repo-files'](call());
    expect(answer.status).toBe(200);
    expect(JSON.parse(String(answer.body))).toMatchObject({ state: 'pending', digest: DIGEST });
    expect(seen).toEqual(['ferret-1']);
  });

  test('POST approves the digest it carries and nothing else, and a refusal keeps its words and status', async () => {
    const seen: unknown[] = [];
    const routes = repoFilesRoutes({
      read: async () => ({ state: 'none', folder: '/w', entries: [] }),
      approve: async (id, request) => {
        seen.push([id, request]);
        if (request.digest === 'b'.repeat(64)) throw new McpInventoryRefusal(409, 'repo_files_changed', 'changed');
        return { approval: 'approved', changed: true, resumed: 2 };
      },
    });
    const approved = await routes['POST /v1/ferrets/:ferretId/mcp/repo-files/approve'](call({ digest: DIGEST }));
    expect(JSON.parse(String(approved.body))).toEqual({ approval: 'approved', changed: true, resumed: 2 });
    expect(seen).toEqual([['ferret-1', { digest: DIGEST }]]);
    await expect(
      routes['POST /v1/ferrets/:ferretId/mcp/repo-files/approve'](call({ digest: 'b'.repeat(64) })),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      routes['POST /v1/ferrets/:ferretId/mcp/repo-files/approve'](call({ digest: 'nope' })),
    ).rejects.toBeDefined();
  });
});
