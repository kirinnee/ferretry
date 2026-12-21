import { expect, it } from 'bun:test';
import { registryPublicRoutes } from '../../../daemon/lib/routes/registry-public.ts';
import { bodyOf, callRoute } from '../../support/route-driver.ts';

const ID = `cat_${'a'.repeat(22)}`;
function rig() {
  const changes: string[] = [];
  let visibility = 'members';
  const routes = registryPublicRoutes({
    registries: {
      publicRegistry: async () => visibility === 'public',
      setVisibility: async (id, next) => {
        changes.push(`${id}:${next}`);
        visibility = next;
        return { id, visibility };
      },
    },
    target: () => ({
      kind: 'ready',
      appOrigin: 'https://app.example',
      daemonUrl: 'http://localhost:4900',
      daemonId: `fy_daemon_${'a'.repeat(43)}`,
    }),
  });
  return { routes, changes };
}
const status = (a: Awaited<ReturnType<typeof callRoute>>) =>
  a.error === undefined ? a.response.status : a.error.status;
it('asks for a fresh publish-registry proof for sharing.configure, spends it once, and asks nothing to turn off', async () => {
  const r = rig();
  const path = '/v1/registries/:id/visibility';
  const params = { id: ID };
  const acts: string[] = [];
  let fresh = true;
  const proof = (act: string) => {
    acts.push(act);
    const had = fresh;
    fresh = false;
    return had;
  };
  const asked = await callRoute(r.routes, 'PUT', path, {
    params,
    body: { visibility: 'public' },
    governed: { fresh: false },
  });
  expect(status(asked)).toBe(403);
  const demands = [(bodyOf(asked) as { demand: unknown }).demand];
  expect(
    status(
      await callRoute(r.routes, 'PUT', path, {
        params,
        body: { visibility: 'public' },
        governed: { fresh: true },
        proof,
      }),
    ),
  ).toBe(200);
  expect(
    status(
      await callRoute(r.routes, 'PUT', path, {
        params,
        body: { visibility: 'public' },
        governed: { fresh: true },
        proof,
      }),
    ),
  ).toBe(403);
  expect(acts).toEqual(['publish-registry', 'publish-registry']);
  expect(demands).toEqual([{ capability: 'sharing', axis: 'configure', act: 'publish-registry' }]);
  expect(
    status(
      await callRoute(r.routes, 'PUT', path, { params, body: { visibility: 'members' }, governed: { fresh: false } }),
    ),
  ).toBe(200);
  expect(r.changes).toEqual([`${ID}:public`, `${ID}:members`]);
});
it('refuses publication from a caller with no passkey proof at all — no governance, no bypass — and still turns it off', async () => {
  const r = rig();
  const params = { id: ID };
  const refused = await callRoute(r.routes, 'PUT', '/v1/registries/:id/visibility', {
    params,
    body: { visibility: 'public' },
  });
  expect(status(refused)).toBe(403);
  expect(bodyOf(refused)).toMatchObject({ code: 'grant_step_up_required', demand: { act: 'publish-registry' } });
  expect(r.changes).toEqual([]);
  expect(
    status(
      await callRoute(r.routes, 'PUT', '/v1/registries/:id/visibility', { params, body: { visibility: 'members' } }),
    ),
  ).toBe(200);
  expect(r.changes).toEqual([`${ID}:members`]);
});
it('refuses agents and invalid ids, and only returns a code-free public link while public', async () => {
  const r = rig();
  const params = { id: ID };
  expect(status(await callRoute(r.routes, 'GET', '/v1/registries/:id/public-link', { params }))).toBe(409);
  expect(
    status(
      await callRoute(r.routes, 'PUT', '/v1/registries/:id/visibility', {
        params,
        body: { visibility: 'public' },
        ferret: true,
      }),
    ),
  ).toBe(403);
  expect(
    status(
      await callRoute(r.routes, 'PUT', '/v1/registries/:id/visibility', {
        params: { id: 'x' },
        body: { visibility: 'public' },
      }),
    ),
  ).toBe(404);
  await callRoute(r.routes, 'PUT', '/v1/registries/:id/visibility', {
    params,
    body: { visibility: 'public' },
    proof: () => true,
  });
  const answer = bodyOf(await callRoute(r.routes, 'GET', '/v1/registries/:id/public-link', { params })) as {
    link: string;
    notice: string;
  };
  expect(new URL(answer.link).pathname).toBe('/registry');
  expect(answer.link).toContain(`registry=${ID}`);
  expect(answer.link).not.toContain('share=');
  expect(answer.link).not.toContain('code=');
  expect(answer.notice).toContain('IP address');
});

it('names public access in the passkey prompt', async () => {
  const { stepUpAct } = await import('../../../../access/app/lib/grants.ts');
  const { STEP_UP_ACTS, CAPABILITIES } = await import('@ferretry/core-gate/contract');
  expect(stepUpAct({ capability: CAPABILITIES.sharing, axis: 'use', act: STEP_UP_ACTS.publishRegistry })).toBe(
    'make a registry public so anyone can read and install it',
  );
});

it('keeps the share-link refusal when no carrier reaches the publisher', async () => {
  const routes = registryPublicRoutes({
    registries: { publicRegistry: async () => true, setVisibility: async () => ({}) },
    target: () => ({ kind: 'unavailable', reason: 'No carrier reaches this machine.' }),
  });
  const refused = await callRoute(routes, 'GET', '/v1/registries/:id/public-link', { params: { id: ID } });
  expect(refused.error?.code).toBe('share_link_unavailable');
  expect(status(refused)).toBe(503);
});

it('preserves domain refusals', async () => {
  const { RegistryRefusal } = await import('../../../daemon/lib/shared-registries/refusal.ts');
  let missing = true;
  const routes = registryPublicRoutes({
    registries: {
      publicRegistry: async () => true,
      setVisibility: async () => {
        if (missing) throw new RegistryRefusal('registry_unknown', 'there is no such registry');
        return {};
      },
    },
    target: () => ({ kind: 'unavailable', reason: 'No carrier.' }),
  });
  const call = { params: { id: ID }, body: { visibility: 'public' }, proof: () => true };
  expect(status(await callRoute(routes, 'PUT', '/v1/registries/:id/visibility', call))).toBe(404);
  missing = false;
  expect(status(await callRoute(routes, 'PUT', '/v1/registries/:id/visibility', call))).toBe(200);
});
