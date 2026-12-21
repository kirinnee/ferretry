import { expect, it } from 'bun:test';
import { publicGuestRoutes } from '../../../daemon/lib/registry-public/routes.ts';
import { LiveGuestSessions } from '../../../daemon/lib/registry-public/sessions.ts';

it('binds reads to one registry and stops at thirty requests per live session', async () => {
  const live = new LiveGuestSessions();
  live.track('one', 's', () => undefined);
  const paths: string[] = [];
  const routes = publicGuestRoutes({
    live,
    now: () => 0,
    registries: {
      publicRegistry: async id => id === 'one',
      publicManifest: async id => {
        paths.push(id);
        return { manifest: { revision: 2 } };
      },
      publicVersionsRevision: async () => 2,
      publicVersions: async () => ({ versions: { revision: 2 } }),
      publicItem: async () => ({ itemId: 'item' }),
    },
  });
  const manifest = routes.find(r => r.path.endsWith('/manifest'))!;
  const context = (registryId = 'one', headers = new Map<string, string>()) => ({
    holder: 'guest:one',
    session: 's',
    params: new Map([['registryId', registryId]]),
    request: { method: 'GET', headers, text: async () => '' },
  });
  expect((await manifest.handle(context() as never)).status).toBe(200);
  expect((await manifest.handle(context('one', new Map([['if-none-match', '"2"']])) as never)).status).toBe(304);
  await expect(manifest.handle(context('two') as never)).rejects.toMatchObject({
    status: 404,
    code: 'registry_unknown',
  });
  for (let n = 0; n < 28; n++) await manifest.handle(context() as never);
  await expect(manifest.handle(context() as never)).rejects.toMatchObject({ status: 429, code: 'guest_rate_limited' });
  expect(paths).toHaveLength(30);
});
