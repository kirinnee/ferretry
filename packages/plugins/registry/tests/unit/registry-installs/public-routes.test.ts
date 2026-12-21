import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { publicInstallRoutes } from '../../../daemon/lib/routes/public-installs.ts';
import { RegistryInstallRefusalError } from '../../../daemon/lib/registry-installs/ports.ts';
import { installPreview } from '../app/support/registry-views.ts';
import { projectTarget, runtimeTarget } from './service-support.ts';

const locator = { type: 'https' as const, url: 'https://example.org/export.json' };
const opened = {
  locator,
  source: 'registry' as const,
  fetchedFrom: locator.url,
  items: [{ kind: 'mcp' as const, name: 'example', summary: 'Example' }],
};
const context = (body: unknown) =>
  ({
    credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: 'f1' },
    actor: undefined,
    governance: { governed: false },
    params: new Map(),
    request: {
      headers: new Map(),
      query: new Map(),
      text: async (limit: number) => {
        expect(limit).toBe(16384);
        return JSON.stringify(body);
      },
    },
  }) as never;
test('public metadata and each scoped preview accept only a locator and use the route caller', async () => {
  const calls: unknown[] = [];
  const routes = publicInstallRoutes({
    openPublic: async value => {
      calls.push(value);
      return opened;
    },
    previewPublic: async (scope, request, caller) => {
      calls.push({ scope, request, caller });
      return installPreview();
    },
  });
  const open = routes.find(route => route.path === '/v1/registry/public/open');
  if (open === undefined) throw Error('metadata route missing');
  const response = await open.handle(context({ public: locator }));
  expect(response).toMatchObject({ status: 200, body: JSON.stringify(opened) });
  for (const target of [{ scope: 'machine' as const }, projectTarget(), runtimeTarget()]) {
    const route = routes.find(route => route.path === `/v1/registry-installs/${target.scope}/public-preview`);
    if (route === undefined) throw Error('preview route missing');
    const body = { public: locator, target };
    expect(await route.handle(context(body))).toMatchObject({ status: 200 });
    expect(calls.at(-1)).toEqual({
      scope: target.scope,
      request: body,
      caller: { id: 'agents', mayListSecrets: false },
    });
  }
  expect(calls[0]).toEqual(locator);
  const before = calls.length;
  await expect(open.handle(context({ public: locator, provenance: { source: 'public' } }))).rejects.toBeInstanceOf(
    ApiError,
  );
  expect(calls).toHaveLength(before);
});
test('public read refusals keep their business code, while unexpected faults remain faults', async () => {
  for (const error of [
    new RegistryInstallRefusalError('registry_not_installable', 'Nothing changed.'),
    new Error('unexpected fault'),
  ]) {
    const routes = publicInstallRoutes({
      openPublic: async () => {
        throw error;
      },
      previewPublic: async () => {
        throw error;
      },
    });
    for (const route of [routes[0], routes[1]]) {
      if (route === undefined) throw Error('missing route');
      const body = route.path.endsWith('/open')
        ? { public: locator }
        : { public: locator, target: { scope: 'machine' } };
      const failure = await Promise.resolve(route.handle(context(body))).catch(caught => caught);
      if (error instanceof RegistryInstallRefusalError) expect(failure).toBeInstanceOf(ApiError);
      else expect(failure).toBe(error);
    }
  }
});
