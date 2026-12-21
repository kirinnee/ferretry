import { expect, test } from 'bun:test';
import { linkOpenRoutes } from '../../../daemon/lib/routes/link-open.ts';
import { linkWorld } from '../../support/worker/links.ts';
import { installPreview } from '../app/support/registry-views.ts';
import { projectTarget, runtimeTarget } from './service-support.ts';

const context = (body: unknown, configure: readonly string[] = []) =>
  ({
    credential: { tokenClass: 'device', principal: { holder: 'device-one' } },
    governance: {
      decide: (demand: { axis: string; capability: string }) => ({
        allowed: demand.axis === 'configure' && configure.includes(demand.capability),
      }),
    },
    params: new Map(),
    request: { headers: new Map(), query: new Map(), text: async () => JSON.stringify(body) },
  }) as never;

test('link hand-off, reload and scoped previews are caller-bound person reads and return only service answers', async () => {
  const w = await linkWorld();
  const calls: unknown[] = [];
  const opened = {
    openedId: `cip_${'A'.repeat(22)}`,
    expiresAt: w.link.notAfter,
    provenance: { source: 'link' },
    summary: 'Example',
    kind: 'public',
  } as never;
  const routes = linkOpenRoutes({
    openLink: async (...args) => {
      calls.push(args);
      return opened;
    },
    resumeLink: async (...args) => {
      calls.push(args);
      return opened;
    },
    previewLink: async (...args) => {
      calls.push(args);
      return installPreview();
    },
  });
  for (const route of routes) {
    expect(route.caller).toBe('person');
    expect(route.noStore).toBe(true);
    if (route.method === 'GET') {
      expect(await route.handle(context(undefined))).toMatchObject({
        status: 200,
        body: JSON.stringify({ ready: true, scopes: [] }),
      });
      const { CONFIGURE } = await import('../../../contract/policy.ts');
      expect(await route.handle(context(undefined, [CONFIGURE.filesystem.capability]))).toMatchObject({
        body: JSON.stringify({ ready: true, scopes: ['project'] }),
      });
      expect(await route.handle(context(undefined, [CONFIGURE.fleet.capability]))).toMatchObject({
        body: JSON.stringify({ ready: true, scopes: ['machine', 'runtime'] }),
      });
      continue;
    }
    const body = route.path.endsWith('/open')
      ? { publisher: w.link.publisher, bundle: w.bundle }
      : route.path.endsWith('/resume')
        ? { openedId: `cip_${'A'.repeat(22)}` }
        : {
            openedId: `cip_${'A'.repeat(22)}`,
            target: route.path.includes('/project/')
              ? projectTarget()
              : route.path.includes('/runtime/')
                ? runtimeTarget()
                : { scope: 'machine' },
          };
    expect(await route.handle(context(body))).toMatchObject({ status: 200 });
    const args = calls.at(-1) as unknown[];
    expect(args.at(-1)).toEqual({ id: 'device:device-one', mayListSecrets: false });
    if (!route.path.endsWith('/resume')) expect(args.at(-2)).toEqual(body);
  }
  const first = routes.find(route => route.path.endsWith('/open'));
  if (first === undefined) throw Error('missing intake route');
  await expect(
    first.handle(context({ publisher: w.link.publisher, bundle: w.bundle, key: 'A'.repeat(43) })),
  ).rejects.toThrow();
});
