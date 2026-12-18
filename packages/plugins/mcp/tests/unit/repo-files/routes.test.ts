import { describe, expect, test } from 'bun:test';
import type { ApiRequest, CallContext } from '@ferretry/kernel/contract';
import { CAPABILITY_NAMES, type CapabilityGrants, decideCapability } from '@ferretry/core-gate/contract';
import { McpInventoryRefusal } from '../../../daemon/lib/inventory/service.ts';
import manifest from '../../../manifest.ts';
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

/**
 * THROUGH ADMISSION (Gate's one grant rule, with the route's own declared demand): approving lets repository code run and starts
 * ferrets, so a governed device needs the FLEET's configure axis — a device holding filesystem.configure alone is refused.
 */
describe('who may approve (the route’s declared capability through Gate’s grant rule)', () => {
  const descriptor = manifest.actions.routes.find(
    candidate => candidate.key === 'POST /v1/ferrets/:ferretId/mcp/repo-files/approve',
  );
  const demand = {
    capability: descriptor?.capability?.capability as never,
    axis: descriptor?.capability?.axis as 'use' | 'configure',
  };
  const all = (grant: { use: boolean; configure: boolean }): CapabilityGrants =>
    Object.fromEntries(CAPABILITY_NAMES.map(name => [name, grant])) as CapabilityGrants;
  const device = (only: Partial<Record<(typeof CAPABILITY_NAMES)[number], { use: boolean; configure: boolean }>>) =>
    ({ ...all({ use: false, configure: false }), ...only }) as CapabilityGrants;
  const governed = (deviceGrants: CapabilityGrants, stepUp = true) =>
    decideCapability(demand, {
      grants: all({ use: true, configure: true }),
      governed: true,
      hostLocal: false,
      stepUp,
      device: deviceGrants,
    });

  test('the demand is fleet.configure', () => {
    expect(String(demand.capability)).toContain('fleet');
    expect(demand.axis).toBe('configure');
  });

  test('a device with filesystem.configure only is refused, and so is one with fleet.use only', () => {
    expect(governed(device({ filesystem: { use: true, configure: true } }))).toEqual({
      allowed: false,
      refusal: 'device-not-granted',
    });
    expect(governed(device({ fleet: { use: true, configure: false } }))).toEqual({
      allowed: false,
      refusal: 'device-not-granted',
    });
  });

  test('a device with fleet.configure is admitted only with the passkey step-up', () => {
    const fleet = device({ fleet: { use: true, configure: true } });
    expect(governed(fleet)).toEqual({ allowed: true, refusal: 'granted', steppedUp: true });
    expect(governed(fleet, false)).toEqual({ allowed: false, refusal: 'step-up-required' });
  });

  test('reading what the files would run stays a filesystem use', () => {
    const read = manifest.actions.routes.find(
      candidate => candidate.key === 'GET /v1/ferrets/:ferretId/mcp/repo-files',
    );
    const readDemand = { capability: read?.capability?.capability as never, axis: read?.capability?.axis as 'use' };
    expect(
      decideCapability(readDemand, {
        grants: all({ use: true, configure: true }),
        governed: true,
        hostLocal: false,
        stepUp: false,
        device: device({ filesystem: { use: true, configure: false } }),
      }).allowed,
    ).toBe(true);
  });
});
