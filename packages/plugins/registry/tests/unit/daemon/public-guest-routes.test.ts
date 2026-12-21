import { expect, it } from 'bun:test';
import { publicGuestRoutes } from '../../../daemon/lib/registry-public/routes.ts';
import { LiveGuestSessions } from '../../../daemon/lib/registry-public/sessions.ts';
import { rig, SKILL_PATH } from '../shared-registries/support.ts';

it('binds reads to one registry and stops at thirty requests per live session', async () => {
  const r = await rig();
  const { id } = await r.service.create({ name: 'Public' });
  await r.service.setVisibility(id, 'public');
  const live = new LiveGuestSessions();
  live.track(id, 's', () => undefined);
  const routes = publicGuestRoutes({ live, now: () => 0, registries: r.service });
  const manifest = routes.find(route => route.path.endsWith('/manifest'))!;
  const context = (registryId = id, headers = new Map<string, string>()) => ({
    holder: `guest:${id}`,
    session: 's',
    params: new Map([['registryId', registryId]]),
    request: { method: 'GET', headers, text: async () => '' },
  });
  expect((await manifest.handle(context() as never)).status).toBe(200);
  expect((await manifest.handle(context(id, new Map([['if-none-match', '"2"']])) as never)).status).toBe(304);
  await expect(manifest.handle(context('two') as never)).rejects.toMatchObject({
    status: 404,
    code: 'registry_unknown',
  });
  for (let n = 0; n < 28; n++) await manifest.handle(context() as never);
  await expect(manifest.handle(context() as never)).rejects.toMatchObject({ status: 429, code: 'guest_rate_limited' });
});

it('serves version tags and item payloads, and hides malformed, withdrawn and retired items', async () => {
  const r = await rig();
  const { id } = await r.service.create({ name: 'Public' });
  const source = { kind: 'skill', skill: SKILL_PATH } as const;
  const preview = await r.service.previewItem(id, { source });
  const { itemId } = await r.service.addItem(id, { source, digest: preview.digest });
  await r.service.setVisibility(id, 'public');
  const live = new LiveGuestSessions();
  live.track(id, 's', () => undefined);
  const routes = publicGuestRoutes({ live, now: () => 0, registries: r.service });
  const versions = routes.find(route => route.path.endsWith('/versions'))!;
  const item = routes.find(route => route.path.endsWith('/:version'))!;
  const context = (item = itemId, version = '1', tag = '') => ({
    holder: `guest:${id}`,
    session: 's',
    params: new Map([
      ['registryId', id],
      ['itemId', item],
      ['version', version],
    ]),
    request: { method: 'GET', headers: new Map([['if-none-match', tag]]), text: async () => '' },
  });
  expect((await versions.handle(context() as never)).status).toBe(200);
  expect((await versions.handle(context(itemId, '1', '"3"') as never)).status).toBe(304);
  expect((await item.handle(context() as never)).status).toBe(200);
  for (const [route, call] of [
    [versions, context('bad')],
    [item, context(itemId, 'bad')],
    [item, context(itemId, '99')],
  ] as const)
    await expect(route.handle(call as never)).rejects.toMatchObject({ status: 404, code: 'item_unknown' });
  await r.service.withdraw(id, itemId);
  await expect(versions.handle(context() as never)).rejects.toMatchObject({ status: 404, code: 'item_unknown' });
  await expect(item.handle(context() as never)).rejects.toMatchObject({ status: 404, code: 'item_unknown' });
  await r.service.setVisibility(id, 'members');
  await expect(versions.handle(context() as never)).rejects.toMatchObject({ status: 404, code: 'registry_unknown' });
});

it('preserves a signing refusal instead of offering an unsigned manifest', async () => {
  const r = await rig();
  const { id } = await r.service.create({ name: 'Public' });
  await r.service.setVisibility(id, 'public');
  r.identity = undefined;
  const live = new LiveGuestSessions();
  live.track(id, 's', () => undefined);
  const route = publicGuestRoutes({ live, now: () => 0, registries: r.service })[0]!;
  await expect(
    route.handle({
      holder: `guest:${id}`,
      session: 's',
      params: new Map([['registryId', id]]),
      request: { headers: new Map() },
    } as never),
  ).rejects.toMatchObject({ status: 503, code: 'signing_unavailable' });
});
