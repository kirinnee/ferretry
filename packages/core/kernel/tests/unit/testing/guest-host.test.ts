import { expect, test } from 'bun:test';
import { definePlugin, implementDaemon, memberRoute, route } from '../../../manifest/index.ts';
import { testHost } from '../../../testing/index.ts';
import { guest, member } from '../../../testing/admission.ts';

const manifest = definePlugin({
  id: 'registry',
  title: 'Registry',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  actions: {
    routes: [
      route('GET /v1/open', { minimum: 'none', caller: 'any', audit: { skip: 'read' }, guard: { none: 'test' } }),
    ],
    memberRoutes: ['guest', 'key'].map(kind =>
      memberRoute(`GET /v1/shared/${kind}`, {
        member: kind as 'guest' | 'key',
        noStore: true,
        audit: { skip: 'read' },
        guard: { none: 'test' },
      }),
    ),
  },
});
const answer = async () => ({ status: 200, headers: new Map<string, string>(), body: '{}' });
test('test host gives guest callers the same separate tables as the real kernel', async () => {
  const host = await testHost({
    plugins: [
      implementDaemon(manifest, {
        build: () => ({
          routes: { 'GET /v1/open': answer },
          memberRoutes: { 'GET /v1/shared/guest': answer, 'GET /v1/shared/key': answer },
        }),
      }),
    ],
  });
  for (const [caller, kind] of [
    [guest('one'), 'guest'],
    [member('one'), 'key'],
  ] as const) {
    expect((await host.request('GET', `/v1/shared/${kind}`, { as: caller })).status).toBe(200);
    expect((await host.request('GET', `/v1/shared/${kind === 'guest' ? 'key' : 'guest'}`, { as: caller })).status).toBe(
      403,
    );
    expect((await host.request('GET', '/v1/open', { as: caller })).status).toBe(403);
    expect((await host.request('GET', '/v1/unknown', { as: caller })).status).toBe(403);
  }
  await host.stop();
});
