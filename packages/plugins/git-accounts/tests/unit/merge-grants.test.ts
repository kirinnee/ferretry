/**
 * The owner's merge grants as routes and verbs (point 21): only the owner sets or removes one, a grant can only go to a lead,
 * and the verbs send exactly the owner's words.
 */
import { describe, expect, test } from 'bun:test';
import { deviceStanding, ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import type { PluginClient, VerbHandler } from '@ferretry/kernel/manifest';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import cli from '../../cli/index.ts';
import { MergeGrantsState } from '../../contract/index.ts';
import { mergeGrantRoutes } from '../../daemon/features/merge-consent/grant-routes.ts';
import { type Lineage, MergeGrants } from '../../daemon/features/merge-consent/grants.ts';
import manifest from '../../manifest.ts';

const PROJECT = '00000000-0000-4000-8000-000000000001';
const LEAD = 'lead-1';

function setup(options: { lineage?: Record<string, Lineage>; live?: string[]; folderProject?: string } = {}) {
  const disk = new MemoryStateFolder();
  const lineage = options.lineage ?? { [LEAD]: { kind: 'lead' }, 'helper-1': { kind: 'helper', lead: 'jonas' } };
  const live = new Set(options.live ?? [LEAD, 'helper-1']);
  const grants = new MergeGrants({
    state: disk.port([MergeGrantsState]),
    lineage: async ferret => lineage[ferret] ?? { kind: 'unknown' },
    session: async ferret => (live.has(ferret) ? 'live' : 'gone'),
    now: () => '2026-12-16T12:00:00.000Z',
  });
  const routes = mergeGrantRoutes({
    grants,
    resolve: async reference =>
      reference === 'jonas' || reference === LEAD
        ? { kind: 'ferret', id: LEAD }
        : reference === 'Lead_A1'
          ? { kind: 'ferret', id: 'Lead_A1' }
          : reference === 'helper-1'
            ? { kind: 'ferret', id: 'helper-1' }
            : reference === 'twin'
              ? { kind: 'ambiguous', message: 'two ferrets hold that name' }
              : { kind: 'unknown' },
    projectOf: async () => options.folderProject,
    projectExists: async id => id === PROJECT,
  });
  const call = (standing: object, ferret: string, body?: unknown): CallContext =>
    ({
      ...standing,
      params: new Map([['ferret', ferret]]),
      request: { text: async () => (body === undefined ? '' : JSON.stringify(body)) },
    }) as unknown as CallContext;
  return { grants, routes, call, live };
}

const refusal = async (run: () => Promise<unknown>): Promise<ApiError> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};
const grantsOf = async (response: { readonly body: unknown }) =>
  (JSON.parse(String(response.body)) as { grants: { ferret: string; project: string; by: string; at: string }[] })
    .grants;
const PUT = 'PUT /v1/git-accounts/merge-grants/:ferret' as const;
const DELETE = 'DELETE /v1/git-accounts/merge-grants/:ferret' as const;
const LIST = 'GET /v1/git-accounts/merge-grants' as const;

describe('only the owner grants or takes back leave to merge', () => {
  test('the manifest makes every grant route a person’s, and a write needs secrets.configure', () => {
    const declared = new Map(manifest.actions.routes.map(route => [route.key, route]));
    for (const key of [PUT, DELETE]) {
      expect(declared.get(key)?.caller).toBe('person');
      expect(declared.get(key)?.capability).toEqual({ capability: 'secrets', axis: 'configure' } as never);
    }
    expect(declared.get(LIST)?.caller).toBe('person');
  });

  test('the owner grants a lead for the project they name, and the grant records who gave it', async () => {
    const w = setup();
    const answer = await w.routes[PUT](w.call(ownerStanding(), LEAD, { project: PROJECT }));
    expect(answer.status).toBe(200);
    expect(await grantsOf(answer)).toEqual([{ ferret: LEAD, project: PROJECT, by: 'host', at: expect.any(String) }]);
  });

  test('a paired device grants too, and is named by its device id', async () => {
    const w = setup();
    await w.routes[PUT](w.call(deviceStanding('phone-1'), LEAD, { project: PROJECT }));
    expect((await w.grants.list())[0]?.by).toBe('device:phone-1');
  });

  test('the project defaults to the ferret’s own folder, and without one the owner is told to name it', async () => {
    const withFolder = setup({ folderProject: PROJECT });
    await withFolder.routes[PUT](withFolder.call(ownerStanding(), LEAD, {}));
    expect((await withFolder.grants.list())[0]?.project).toBe(PROJECT);
    const none = setup();
    expect((await refusal(() => none.routes[PUT](none.call(ownerStanding(), LEAD)))).status).toBe(400);
  });

  test('a ferret cannot grant itself, a neighbour or anyone, nor take a grant back', async () => {
    const w = setup();
    for (const who of [LEAD, 'helper-1', 'stranger']) {
      const stand = ferretStanding(who as never);
      expect((await refusal(() => w.routes[PUT](w.call(stand, LEAD, { project: PROJECT })))).status).toBe(403);
      expect((await refusal(() => w.routes[DELETE](w.call(stand, LEAD)))).status).toBe(403);
      expect((await refusal(() => w.routes[LIST](w.call(stand, '')))).status).toBe(403);
    }
    expect(await w.grants.list()).toEqual([]);
    await w.grants.grant(LEAD, PROJECT, 'host');
    await refusal(() => w.routes[DELETE](w.call(ferretStanding(LEAD as never), LEAD)));
    expect(await w.grants.list()).toHaveLength(1);
  });

  test('a grant is refused for a helper, with the lead to grant instead', async () => {
    const w = setup();
    const error = await refusal(() => w.routes[PUT](w.call(ownerStanding(), 'helper-1', { project: PROJECT })));
    expect(error.status).toBe(409);
    expect(error.message).toContain('jonas');
    expect(await w.grants.list()).toEqual([]);
  });

  test('an unknown ferret, an ambiguous callsign and an unknown project are refused', async () => {
    const w = setup();
    expect((await refusal(() => w.routes[PUT](w.call(ownerStanding(), 'nobody', { project: PROJECT })))).status).toBe(
      404,
    );
    expect((await refusal(() => w.routes[PUT](w.call(ownerStanding(), 'twin', { project: PROJECT })))).status).toBe(
      409,
    );
    expect((await refusal(() => w.routes[PUT](w.call(ownerStanding(), LEAD, { project: 'nope' })))).status).toBe(404);
    expect((await refusal(() => w.routes[PUT](w.call(ownerStanding(), LEAD, { surprise: 1 })))).status).toBe(400);
  });

  test('the owner reads the grants and takes one back by callsign, and a repeat changes nothing', async () => {
    const w = setup();
    await w.routes[PUT](w.call(ownerStanding(), 'jonas', { project: PROJECT }));
    expect(await grantsOf(await w.routes[LIST](w.call(ownerStanding(), '')))).toHaveLength(1);
    expect(await grantsOf(await w.routes[DELETE](w.call(ownerStanding(), 'jonas')))).toEqual([]);
    expect(await grantsOf(await w.routes[DELETE](w.call(ownerStanding(), 'jonas')))).toEqual([]);
  });

  test('a grant of a ferret Ferrets no longer lists can still be taken back by its id', async () => {
    const w = setup();
    await w.grants.grant(LEAD, PROJECT, 'host');
    w.live.delete(LEAD);
    expect(await w.grants.list()).toEqual([]);
    await w.routes[DELETE](w.call(ownerStanding(), 'gone-lead-9'));
    await w.routes[DELETE](w.call(ownerStanding(), LEAD));
    w.live.add(LEAD);
    expect(await w.grants.list()).toEqual([]);
  });
});

describe('a grant and a revoke repeat harmlessly, through the kernel’s request receipts', () => {
  test('both routes declare the kernel receipt (a request id), not a bare "naturally idempotent"', () => {
    const declared = new Map(manifest.actions.routes.map(route => [route.key, route]));
    for (const key of [PUT, DELETE]) {
      expect(declared.get(key)?.idempotent).toEqual({ via: 'kernel', reconcile: LIST });
      expect(declared.get(key)?.naturallyIdempotent).toBeUndefined();
    }
  });

  test('the same grant asked twice, a second apart, answers the first giver and time and writes nothing new', async () => {
    const disk = new MemoryStateFolder();
    let clock = '2026-12-16T12:00:00.000Z';
    const grants = new MergeGrants({
      state: disk.port([MergeGrantsState]),
      lineage: async () => ({ kind: 'lead' }),
      session: async () => 'live',
      now: () => clock,
    });
    const first = await grants.grant(LEAD, PROJECT, 'host');
    clock = '2026-12-16T12:00:01.000Z';
    const again = await grants.grant(LEAD, PROJECT, 'device:phone');
    expect(again).toEqual(first);
    expect(again).toMatchObject({ ok: true, grant: { by: 'host', at: '2026-12-16T12:00:00.000Z' } });
  });
});

describe('a grant names a ferret by the id rule Ferrets owns', () => {
  test('an id with capitals, which Ferrets accepts, can be granted, listed and taken back', async () => {
    const w = setup({ lineage: { Lead_A1: { kind: 'lead' } }, live: ['Lead_A1'] });
    expect(await grantsOf(await w.routes[PUT](w.call(ownerStanding(), 'Lead_A1', { project: PROJECT })))).toEqual([
      { ferret: 'Lead_A1', project: PROJECT, by: 'host', at: expect.any(String) },
    ]);
    expect(await w.grants.find('Lead_A1', PROJECT)).toBeDefined();
    expect(await grantsOf(await w.routes[DELETE](w.call(ownerStanding(), 'Lead_A1')))).toEqual([]);
  });

  test('an id Ferrets would refuse is refused here too', async () => {
    const w = setup();
    expect((await w.grants.grant('../escape', PROJECT, 'host')).ok).toBe(false);
    expect((await w.grants.grant('a b', PROJECT, 'host')).ok).toBe(false);
  });
});

describe('fy merge grant | revoke | grants', () => {
  const run = async (verb: string, args: string[], options: Record<string, string | boolean> = {}) => {
    const calls: { route: string; options: unknown }[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const client = {
      call: async (route: string, callOptions: unknown) => {
        calls.push({ route, options: callOptions });
        return { grants: [{ ferret: LEAD, project: PROJECT, by: 'host', at: '2026-12-16T12:00:00.000Z' }] };
      },
    } as unknown as PluginClient;
    const half = cli.build?.({
      manifest: cli.manifest,
      client,
      io: { out: text => void out.push(text), err: text => void err.push(text), isTty: false },
    });
    const code = await (half?.verbs as Record<string, VerbHandler> | undefined)?.[verb]?.({ args, options });
    return { code, calls, out: out.join('\n'), err: err.join('\n') };
  };

  test('grant sends the ferret and the project, and says what the owner now allowed', async () => {
    const answer = await run('merge grant', [LEAD], { project: PROJECT });
    expect(answer.code).toBe(0);
    expect(answer.calls).toEqual([
      {
        route: PUT,
        options: {
          params: { ferret: LEAD },
          body: { project: PROJECT },
          headers: { 'x-fy-request-id': expect.any(String) },
        },
      },
    ]);
    expect(answer.out).toContain(`${LEAD} may now merge`);
  });

  test('grant without --project lets the daemon read the ferret’s own folder', async () => {
    const answer = await run('merge grant', [LEAD]);
    expect(answer.calls[0]).toMatchObject({ options: { body: {} } });
  });

  test('revoke and grants call the matching routes, and naming no ferret is a usage error', async () => {
    expect((await run('merge revoke', [LEAD])).calls[0]).toMatchObject({
      route: DELETE,
      options: { headers: { 'x-fy-request-id': expect.any(String) } },
    });
    expect((await run('merge grants', [], { json: true })).out).toContain('"grants"');
    expect((await run('merge grant', [])).code).toBe(2);
    expect((await run('merge revoke', [])).code).toBe(2);
  });

  test('a refusal from the daemon is printed and the verb fails', async () => {
    const half = cli.build?.({
      manifest: cli.manifest,
      client: {
        call: async () => {
          throw new Error('Only a lead ferret can be given leave to merge');
        },
      } as unknown as PluginClient,
      io: { out: () => {}, err: () => {}, isTty: false },
    });
    expect(await half?.verbs['merge grant']?.({ args: ['helper-1'], options: {} })).toBe(1);
  });
});
