/**
 * The publisher's registry route table, called directly: a ferret only reads the current version of an item, the
 * owner does the rest, and a bad id, a bad version or a refusal is answered with its own status.
 */
import { describe, expect, it } from 'bun:test';
import { sharedRegistryRoutes, type SharedRegistrySubsystem } from '../../../daemon/lib/routes/shared-registries.ts';
import { RegistryRefusal } from '../../../daemon/lib/shared-registries/refusal.ts';
import { STEP_UP_ACTS, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { errorResponse } from '@ferretry/kernel/contract';
import { CODE_PUBLICATION_REFUSAL } from '../../../contract/wire/shared-registry-owner.ts';
import { type Answered, bodyOf, callRoute, recordingService } from '../../support/route-driver.ts';

const REGISTRY = `cat_${'c'.repeat(22)}`;
const ITEM = `itm_${'i'.repeat(22)}`;
const UNDO = `cqu_${'u'.repeat(22)}`;
const OTHER = `itm_${'o'.repeat(22)}`;
const PREVIEW = `pcp_${'a'.repeat(24)}` as const;
const DIGEST = `sha256:${'a'.repeat(64)}`;

it('the real code-export route answers the shared contract refusal with the held review id', async () => {
  const { routes } = table({
    exportRegistry: async (...args: unknown[]) => {
      (args.at(-1) as (subject: `pcp_${string}`, digest: string) => void)(PREVIEW, DIGEST);
      throw new Error('Expected a refusal');
    },
  });
  const result = await callRoute(routes, 'POST', '/v1/registries/:id/export', { params: { id: REGISTRY }, body: {} });
  if (result.error === undefined) throw new Error('Expected the Registry refusal');
  const response = errorResponse(result.error.status, result.error.message, result.error.code, result.error.extra);
  expect(response.status).toBe(CODE_PUBLICATION_REFUSAL.status);
  expect(JSON.parse(response.body)).toEqual({
    ...CODE_PUBLICATION_REFUSAL.body,
    demand: { ...CODE_PUBLICATION_REFUSAL.body.demand, subject: PREVIEW },
  });
});

it('requires fresh proof for plugin mutations and export even for local callers, binds id and digest, and refuses ferrets', async () => {
  const operations = [
    ['POST', '/v1/registries/:id/items', 'addItem', { source: { kind: 'plugin', plugin: 'standup' }, digest: DIGEST }],
    ['POST', '/v1/registries/:id/items/:itemId/versions', 'publishVersion', { digest: DIGEST }],
    ['POST', '/v1/registry-items/:itemId/versions', 'publishItemVersion', { digest: DIGEST }],
    ['PUT', '/v1/registry-items/:itemId/current', 'makeCurrent', { version: 2, from: 1 }],
    ['POST', '/v1/registries/:id/export', 'exportRegistry', {}],
  ] as const;
  for (const [method, path, name, body] of operations) {
    let writes = 0;
    const { routes } = table({
      [name]: async (...args: unknown[]) => {
        (args.at(-1) as (id: string, digest: string) => void)(PREVIEW, DIGEST);
        writes += 1;
        return {};
      },
    });
    for (const caller of [{}, { governed: { fresh: false } }]) {
      const result = await callRoute(routes, method, path, { params: { id: REGISTRY, itemId: ITEM }, body, ...caller });
      expect(result.error?.code).toBe(STEP_UP_REQUIRED_CODE);
      expect(result.error?.extra).toEqual({
        demand: { capability: 'sharing', axis: 'use', act: STEP_UP_ACTS.publishCode, subject: PREVIEW },
      });
    }
    expect(writes).toBe(0);
    expect(
      status(
        await callRoute(routes, method, path, {
          params: { id: REGISTRY, itemId: ITEM },
          body,
          governed: { fresh: true },
        }),
      ),
    ).toBeLessThan(300);
    expect(writes).toBe(1);
    expect(
      status(
        await callRoute(routes, method, path, {
          params: { id: REGISTRY, itemId: ITEM },
          body,
          governed: { fresh: true },
          ferret: true,
        }),
      ),
    ).toBe(403);
    expect(writes).toBe(1);
  }
});

it('claims a subject-bound publishing proof once and refuses another held preview', async () => {
  let claimed = false;
  const proof = (act: string, subject?: string) => {
    if (act !== STEP_UP_ACTS.publishCode || subject !== PREVIEW || claimed) return false;
    claimed = true;
    return true;
  };
  let preview = `pcp_${'b'.repeat(24)}`;
  const { routes } = table({
    addItem: async (...args: unknown[]) => {
      (args.at(-1) as (id: string, digest: string) => void)(preview, DIGEST);
      return {};
    },
  });
  const request = {
    params: { id: REGISTRY },
    body: { source: { kind: 'plugin', plugin: 'standup' }, digest: DIGEST },
    proof,
  };
  expect(status(await callRoute(routes, 'POST', '/v1/registries/:id/items', request))).toBe(403);
  expect(claimed).toBe(false);
  preview = PREVIEW;
  expect(status(await callRoute(routes, 'POST', '/v1/registries/:id/items', request))).toBe(201);
  expect(status(await callRoute(routes, 'POST', '/v1/registries/:id/items', request))).toBe(403);
});

function table(
  overrides: Partial<Record<keyof SharedRegistrySubsystem['registries'], unknown>> = {},
  failWith?: Error,
) {
  const { service, calls } = recordingService<SharedRegistrySubsystem['registries']>(failWith);
  const registries = new Proxy(service, {
    get: (target, name) => (name in overrides ? overrides[name as keyof typeof overrides] : Reflect.get(target, name)),
  });
  return { routes: sharedRegistryRoutes({ registries }), calls };
}

const status = (answered: Answered) =>
  answered.error === undefined ? answered.response.status : answered.error.status;

describe('shared registry routes: reads', () => {
  it('lists registries and items, with or without the source state', async () => {
    const { routes, calls } = table();
    await callRoute(routes, 'GET', '/v1/registries', { ferret: true });
    await callRoute(routes, 'GET', '/v1/registries', { query: [['sourceState', '1']] });
    await callRoute(routes, 'GET', '/v1/registry-items');
    await callRoute(routes, 'GET', '/v1/registry-items', { query: [['sourceState', '1']] });
    expect(calls.map(call => call.args)).toEqual([
      [{ sourceState: false }],
      [{ sourceState: true }],
      [{ sourceState: false }],
      [{ sourceState: true }],
    ]);
  });

  it('reads one item, and answers 404 for an id that could never be one', async () => {
    const { routes, calls } = table();
    await callRoute(routes, 'GET', '/v1/registry-items/:itemId', { params: { itemId: ITEM } });
    expect(calls[0]?.args).toEqual([ITEM, { sourceState: false }]);
    expect(
      (await callRoute(routes, 'GET', '/v1/registry-items/:itemId', { params: { itemId: 'x' } })).error?.code,
    ).toBe('item_unknown');
  });

  it('lets a ferret read only the current version of an item', async () => {
    const { routes, calls } = table({ currentOf: async () => 2 });
    const path = '/v1/registry-items/:itemId/versions/:version';
    expect(status(await callRoute(routes, 'GET', path, { params: { itemId: ITEM, version: '2' }, ferret: true }))).toBe(
      200,
    );
    const older = await callRoute(routes, 'GET', path, { params: { itemId: ITEM, version: '1' }, ferret: true });
    expect(older.error?.status).toBe(403);
    expect(status(await callRoute(routes, 'GET', path, { params: { itemId: ITEM, version: '1' } }))).toBe(200);
    expect(calls.map(call => call.name)).toEqual(['itemVersion', 'itemVersion']);
  });

  it('reads the changes between two versions, and refuses a version that is not a number from 1', async () => {
    const { routes, calls } = table({ currentOf: async () => 2 });
    const path = '/v1/registry-items/:itemId/changes';
    const params = { itemId: ITEM };
    expect(
      status(
        await callRoute(routes, 'GET', path, {
          params,
          query: [
            ['from', '1'],
            ['to', '2'],
          ],
        }),
      ),
    ).toBe(200);
    expect(calls[0]?.args).toEqual([ITEM, 1, 2]);
    expect(
      (
        await callRoute(routes, 'GET', path, {
          params,
          query: [
            ['from', '1'],
            ['to', '2'],
          ],
          ferret: true,
        })
      ).error?.status,
    ).toBe(403);
    for (const bad of ['0', '01', 'x', '', '9999999999'])
      expect(
        (
          await callRoute(routes, 'GET', path, {
            params,
            query: [
              ['from', bad],
              ['to', '2'],
            ],
          })
        ).error?.code,
      ).toBe('version_unknown');
  });
});

describe('shared registry routes: the owner publishes', () => {
  const owner = { ferret: true } as const;

  it('previews an item version for anyone and publishes one for the owner', async () => {
    const { routes, calls } = table();
    const params = { itemId: ITEM };
    expect(
      status(await callRoute(routes, 'POST', '/v1/registry-items/:itemId/versions/preview', { params, ...owner })),
    ).toBe(200);
    expect(
      status(
        await callRoute(routes, 'POST', '/v1/registry-items/:itemId/versions', { params, body: { digest: DIGEST } }),
      ),
    ).toBe(201);
    expect(calls.map(call => call.name)).toEqual(['previewItemVersion', 'publishItemVersion']);
  });

  it('chooses the current version and retires a version', async () => {
    const { routes, calls } = table();
    const params = { itemId: ITEM };
    expect(
      status(
        await callRoute(routes, 'PUT', '/v1/registry-items/:itemId/current', { params, body: { version: 2, from: 1 } }),
      ),
    ).toBe(200);
    expect(
      status(
        await callRoute(routes, 'PATCH', '/v1/registry-items/:itemId/versions/:version', {
          params: { ...params, version: '2' },
          body: { retired: true },
        }),
      ),
    ).toBe(200);
    expect(
      (
        await callRoute(routes, 'PATCH', '/v1/registry-items/:itemId/versions/:version', {
          params: { ...params, version: 'x' },
          body: { retired: true },
        })
      ).error?.code,
    ).toBe('version_unknown');
    expect(calls.map(call => call.name)).toEqual(['makeCurrent', 'setRetired']);
  });

  it('makes, changes and deletes a registry', async () => {
    const { routes, calls } = table();
    const params = { id: REGISTRY };
    expect(status(await callRoute(routes, 'POST', '/v1/registries', { body: { name: 'Team' } }))).toBe(201);
    expect(status(await callRoute(routes, 'PATCH', '/v1/registries/:id', { params, body: { name: 'Crew' } }))).toBe(
      200,
    );
    expect(status(await callRoute(routes, 'DELETE', '/v1/registries/:id', { params }))).toBe(200);
    expect((await callRoute(routes, 'DELETE', '/v1/registries/:id', { params: { id: 'x' } })).error?.code).toBe(
      'registry_unknown',
    );
    expect(calls.map(call => call.name)).toEqual(['create', 'update', 'remove']);
  });

  it('previews, adds, versions and withdraws a registry item', async () => {
    const { routes, calls } = table();
    const params = { id: REGISTRY, itemId: ITEM };
    const source = { kind: 'mcp', mcp: 'pdf-tools' };
    expect(
      status(
        await callRoute(routes, 'POST', '/v1/registries/:id/items/preview', { params, body: { source }, ...owner }),
      ),
    ).toBe(200);
    expect(
      status(await callRoute(routes, 'POST', '/v1/registries/:id/items', { params, body: { source, digest: DIGEST } })),
    ).toBe(201);
    expect(
      status(
        await callRoute(routes, 'POST', '/v1/registries/:id/items/:itemId/versions', {
          params,
          body: { digest: DIGEST },
        }),
      ),
    ).toBe(201);
    expect(status(await callRoute(routes, 'DELETE', '/v1/registries/:id/items/:itemId', { params }))).toBe(200);
    expect(calls.map(call => call.name)).toEqual(['previewItem', 'addItem', 'publishVersion', 'withdraw']);
  });

  it('quick-adds (201 when added, 200 otherwise) and undoes, naming who asked from the credential', async () => {
    const { routes, calls } = table({
      quickAdd: async (_caller: string, request: { itemId: string }) => ({
        outcome: request.itemId === ITEM ? 'added' : 'already',
      }),
    });
    expect(status(await callRoute(routes, 'POST', '/v1/registry-items/quick-add', { body: { itemId: ITEM } }))).toBe(
      201,
    );
    expect(status(await callRoute(routes, 'POST', '/v1/registry-items/quick-add', { body: { itemId: OTHER } }))).toBe(
      200,
    );
    expect(
      status(await callRoute(routes, 'POST', '/v1/registry-items/quick-add/undo', { body: { token: UNDO } })),
    ).toBe(200);
    expect(calls.map(call => [call.name, call.args[0]])).toEqual([['undoQuickAdd', 'host']]);
  });

  it('exports a registry', async () => {
    const { routes, calls } = table();
    expect(
      status(await callRoute(routes, 'POST', '/v1/registries/:id/export', { params: { id: REGISTRY }, body: {} })),
    ).toBe(200);
    expect(calls.map(call => call.name)).toEqual(['exportRegistry']);
  });

  it('refuses a ferret every publishing route', async () => {
    const { routes } = table();
    const params = { id: REGISTRY, itemId: ITEM, version: '1' };
    for (const [method, path] of [
      ['POST', '/v1/registry-items/:itemId/versions'],
      ['PUT', '/v1/registry-items/:itemId/current'],
      ['PATCH', '/v1/registry-items/:itemId/versions/:version'],
      ['POST', '/v1/registries'],
      ['PATCH', '/v1/registries/:id'],
      ['DELETE', '/v1/registries/:id'],
      ['POST', '/v1/registries/:id/items'],
      ['POST', '/v1/registries/:id/items/:itemId/versions'],
      ['DELETE', '/v1/registries/:id/items/:itemId'],
      ['POST', '/v1/registry-items/quick-add'],
      ['POST', '/v1/registry-items/quick-add/undo'],
      ['POST', '/v1/registries/:id/export'],
    ] as const)
      expect((await callRoute(routes, method, path, { params, ferret: true })).error?.status).toBe(403);
  });
});

describe('shared registry routes: who tapped', () => {
  it('names a paired device, the agents or the host from the credential, never from the body', async () => {
    const seen: string[] = [];
    const { routes } = table({
      undoQuickAdd: async (caller: string) => {
        seen.push(caller);
        return {};
      },
    });
    const run = (credential: unknown) => {
      const path = '/v1/registry-items/quick-add/undo';
      const route = routes.find(candidate => candidate.path === path);
      if (route === undefined) throw new Error('no route');
      return route.handle({
        request: { query: new Map(), headers: new Map(), text: async () => JSON.stringify({ token: UNDO }) },
        params: new Map(),
        credential,
      } as never);
    };
    await run({ tokenClass: 'device', principal: { holder: 'fy_device_id_x' } });
    await run(undefined);
    expect(seen).toEqual(['device:fy_device_id_x', 'host']);
  });
});

describe('shared registry routes: refusals', () => {
  it('answers a refusal with its own status and code', async () => {
    const { routes } = table({}, new RegistryRefusal('name_taken', 'that name is taken'));
    const answered = await callRoute(routes, 'GET', '/v1/registries');
    expect(answered.error?.status).toBe(409);
    expect(answered.error?.code).toBe('name_taken');
  });

  it('lets any other failure through', async () => {
    const { routes } = table({}, new Error('disk gone'));
    await expect(callRoute(routes, 'GET', '/v1/registries')).rejects.toThrow('disk gone');
  });

  it('answers the body of a read as the service gave it', async () => {
    const { routes } = table();
    expect(bodyOf(await callRoute(routes, 'GET', '/v1/registries'))).toEqual({ called: 'list' });
  });
});
